import { redirect } from "next/navigation";
import { and, desc, eq, isNull } from "drizzle-orm";
import { requireViewer, pickLocation } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { CHANNEL_LABEL } from "@/components/channel";
import { db } from "@/db";
import { automations, campaigns, customers, messages, segments } from "@/db/schema";
import { fmtDateTime, money } from "@/lib/dates";
import { ensureSystemSegments } from "@/lib/segments";
import { ensureDefaultAutomations } from "@/lib/campaigns";
import { providers } from "@/lib/messaging";
import { cancelCampaign, replyInbox, sendCampaignNow, sendTest, toggleAutomation, upsertAutomation, upsertCampaign, upsertSegment } from "@/actions/marketing";

const TRIGGERS: Record<string, string> = { first_order: "After first order", nth_visit: "On Nth visit", slipping: "Slipping (not seen N days)", lapsed: "Lapsed (N days)", birthday: "Birthday", post_visit_review: "Review ask every Nth visit", app_never_tried: "Never tried App Thru" };
const ORDER_CH = ["counter", "clover", "app_thru", "vlink", "tiffingo", "uber_eats", "doordash", "skip"];

export default async function MarketingPage({ searchParams }: { searchParams: Promise<{ location?: string; tab?: string; edit?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const active = pickLocation(viewer, sp.location);
  if (!active) redirect("/dashboard");
  const brandId = active.brandId;
  const ok = viewer.brandIds.includes(brandId) || (viewer.isOwner && viewer.locations.some((l) => l.brandId === brandId));
  if (!ok) redirect("/dashboard");
  await ensureSystemSegments(brandId);
  await ensureDefaultAutomations(brandId);
  const tab = sp.tab ?? "campaigns";
  const segs = await db.select().from(segments).where(eq(segments.brandId, brandId)).orderBy(desc(segments.system), segments.name);
  const camps = await db.select().from(campaigns).where(eq(campaigns.brandId, brandId)).orderBy(desc(campaigns.createdAt));
  const autos = await db.select().from(automations).where(eq(automations.brandId, brandId)).orderBy(automations.name);
  const inbox = await db.select({ m: messages, c: customers }).from(messages).leftJoin(customers, eq(customers.id, messages.customerId)).where(and(eq(messages.brandId, brandId), eq(messages.direction, "in"), isNull(messages.handledAt))).orderBy(desc(messages.createdAt)).limit(50);
  const recentOut = await db.select({ m: messages, c: customers }).from(messages).leftJoin(customers, eq(customers.id, messages.customerId)).where(and(eq(messages.brandId, brandId), eq(messages.direction, "out"))).orderBy(desc(messages.createdAt)).limit(20);
  const consented = await db.$count(customers, and(eq(customers.brandId, brandId), eq(customers.marketingConsent, true), isNull(customers.unsubscribedAt)));
  const total = await db.$count(customers, eq(customers.brandId, brandId));
  const editing = sp.edit ? camps.find((c) => c.id === sp.edit) : undefined;
  const T = (v: string, label: string, n?: number) => <a href={`/marketing?location=${active.id}&tab=${v}`} className={`px-3 py-1.5 rounded-lg text-sm ${tab === v ? "bg-[var(--chai)] text-white" : "bg-white border border-[var(--line)]"}`}>{label}{n ? ` · ${n}` : ""}</a>;

  return (
    <Shell viewer={viewer} locationId={active.id}>
      <PageTitle
        title="Marketing"
        subtitle={`${consented} of ${total} customers consented · providers: WhatsApp ${providers.whatsapp ? "on" : "off (dev log)"}, SMS ${providers.sms ? "on" : "off (dev log)"}, email ${providers.email ? "on" : "off (dev log)"}`}
        actions={<div className="flex gap-2">{T("campaigns", "Campaigns", camps.length)}{T("automations", "Automations", autos.filter((a) => a.active).length)}{T("segments", "Segments", segs.length)}{T("inbox", "Inbox", inbox.length)}</div>}
      />

      {tab === "campaigns" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <form action={upsertCampaign} className="card space-y-3">
            <h2 className="font-semibold">{editing ? "Edit campaign" : "New campaign"}</h2>
            <input type="hidden" name="brandId" value={brandId} />
            {editing && <input type="hidden" name="id" value={editing.id} />}
            <div><label className="label">Name</label><input name="name" className="input" defaultValue={editing?.name ?? ""} placeholder="Diwali week — 2-for-1 chai" required /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label">Channel</label><select name="channel" className="input" defaultValue={editing?.channel ?? "whatsapp"}><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="email">Email</option></select></div>
              <div><label className="label">Audience</label><select name="segmentId" className="input" defaultValue={editing?.segmentId ?? ""}>{segs.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.lastCount ?? "?"})</option>)}</select></div>
            </div>
            <div><label className="label">Message · use {"{{name}}"} and {"{{code}}"}</label><textarea name="body" rows={4} className="input" defaultValue={editing?.body ?? ""} placeholder="Hi {{name}}, this week at The Chai Bar: buy one masala chai, get one free with {{code}}. Show this message at the counter or use the code in App Thru." required /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label">Promo code</label><input name="promoCode" className="input" defaultValue={editing?.promoCode ?? ""} placeholder="DIWALI" /></div>
              <div><label className="label">WhatsApp template name</label><input name="templateName" className="input" defaultValue={editing?.templateName ?? ""} placeholder="chai_promo_v1" /></div>
            </div>
            <div><label className="label">Schedule (blank = save as draft)</label><input name="scheduledAt" type="datetime-local" className="input" /></div>
            <button className="btn-primary w-full">{editing ? "Save" : "Create"}</button>
            <p className="text-xs text-[#7a6a5c]">WhatsApp marketing must use a Meta-approved template (the body here fills its variables). SMS and email send the body as written plus the STOP footer. CASL: only consented customers are ever included.</p>
          </form>
          <div className="card lg:col-span-2 overflow-x-auto">
            <h2 className="font-semibold mb-2">Campaigns</h2>
            <table className="table">
              <thead><tr><th>Campaign</th><th>Audience</th><th>Status</th><th>Sent</th><th>Delivered</th><th>Replied</th><th>Orders ≤7d</th><th>Revenue</th><th>Cost</th><th></th></tr></thead>
              <tbody>
                {camps.map((c) => (
                  <tr key={c.id}>
                    <td className="font-medium">{c.name}<div className="text-xs text-[#7a6a5c]">{c.channel}{c.promoCode ? ` · ${c.promoCode}` : ""}{c.scheduledAt ? ` · ${fmtDateTime(c.scheduledAt)}` : ""}</div></td>
                    <td>{segs.find((s) => s.id === c.segmentId)?.name ?? "—"}<div className="text-xs text-[#7a6a5c]">{c.audienceCount || ""}</div></td>
                    <td><Badge tone={c.status === "sent" ? "good" : c.status === "sending" || c.status === "scheduled" ? "info" : c.status === "cancelled" ? "bad" : "neutral"}>{c.status}</Badge></td>
                    <td>{c.sentCount}{c.failedCount ? <span className="text-xs text-red-700"> / {c.failedCount} failed</span> : null}</td><td>{c.deliveredCount}</td><td>{c.repliedCount}</td><td>{c.attributedOrders}</td><td>{money(c.attributedCents)}</td><td>{money(c.costCents)}</td>
                    <td className="whitespace-nowrap">
                      {(c.status === "draft" || c.status === "scheduled") && <><a className="btn-secondary btn-sm mr-1" href={`/marketing?location=${active.id}&edit=${c.id}`}>Edit</a><form action={sendTest} className="inline-flex gap-1 mr-1"><input type="hidden" name="id" value={c.id} /><input name="to" className="input !w-32 !py-1" placeholder="test phone/email" required /><button className="btn-secondary btn-sm">Test</button></form><form action={sendCampaignNow} className="inline"><input type="hidden" name="id" value={c.id} /><button className="btn-primary btn-sm mr-1">Send now</button></form><form action={cancelCampaign} className="inline"><input type="hidden" name="id" value={c.id} /><button className="btn-secondary btn-sm">Cancel</button></form></>}
                    </td>
                  </tr>
                ))}
                {camps.length === 0 && <tr><td colSpan={10} className="text-[#7a6a5c]">No campaigns yet.</td></tr>}
              </tbody>
            </table>
            <h3 className="font-semibold text-sm mt-4 mb-1">Recent sends</h3>
            <ul className="text-xs text-[#7a6a5c] space-y-0.5">{recentOut.map(({ m, c }) => <li key={m.id}>{fmtDateTime(m.createdAt)} · {m.channel} → {c?.name ?? m.to} · <Badge tone={m.status === "failed" ? "bad" : m.status === "delivered" ? "good" : "neutral"}>{m.status}</Badge>{m.error ? ` ${m.error}` : ""}</li>)}</ul>
          </div>
        </div>
      )}

      {tab === "automations" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <form action={upsertAutomation} className="card space-y-3">
            <h2 className="font-semibold">New automation</h2>
            <input type="hidden" name="brandId" value={brandId} />
            <div><label className="label">Name</label><input name="name" className="input" required /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label">Trigger</label><select name="trigger" className="input">{Object.entries(TRIGGERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div><label className="label">N (visits/days)</label><input name="paramN" type="number" className="input" placeholder="5 / 21" /></div>
              <div><label className="label">Channel</label><select name="channel" className="input"><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="email">Email</option></select></div>
              <div><label className="label">Cooldown days</label><input name="cooldownDays" type="number" className="input" defaultValue={60} /></div>
            </div>
            <div><label className="label">Message</label><textarea name="body" rows={3} className="input" required /></div>
            <div className="grid grid-cols-2 gap-2"><div><label className="label">Promo code</label><input name="promoCode" className="input" /></div><div><label className="label">WA template</label><input name="templateName" className="input" /></div></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" /> Active</label>
            <button className="btn-primary w-full">Create</button>
          </form>
          <div className="card lg:col-span-2 overflow-x-auto">
            <h2 className="font-semibold mb-2">Automations · run every 5 min by the cron, quiet hours 9 pm–9 am</h2>
            <table className="table">
              <thead><tr><th>Name</th><th>Trigger</th><th>Channel</th><th>Message</th><th>Sent</th><th>Cooldown</th><th></th></tr></thead>
              <tbody>
                {autos.map((a) => (
                  <tr key={a.id} className={a.active ? "" : "opacity-60"}>
                    <td className="font-medium">{a.name}</td><td className="text-xs">{TRIGGERS[a.trigger]}{Object.keys(a.params).length ? ` (${Object.values(a.params).join(",")})` : ""}</td><td>{a.channel}</td><td className="text-xs max-w-md">{a.body}{a.promoCode ? <div className="text-[#7a6a5c]">code {a.promoCode}</div> : null}</td><td>{a.sentCount}</td><td>{a.cooldownDays}d</td>
                    <td><form action={toggleAutomation}><input type="hidden" name="id" value={a.id} /><button className={`${a.active ? "btn-secondary" : "btn-primary"} btn-sm`}>{a.active ? "Pause" : "Activate"}</button></form></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "segments" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <form action={upsertSegment} className="card space-y-3">
            <h2 className="font-semibold">New segment</h2>
            <input type="hidden" name="brandId" value={brandId} />
            <div><label className="label">Name</label><input name="name" className="input" required /></div>
            <div><label className="label">Description</label><input name="description" className="input" /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label">Min visits</label><input name="minVisits" type="number" className="input" /></div>
              <div><label className="label">Max visits</label><input name="maxVisits" type="number" className="input" /></div>
              <div><label className="label">Seen within (days)</label><input name="lastSeenWithinDays" type="number" className="input" /></div>
              <div><label className="label">Not seen for (days)</label><input name="lastSeenOlderThanDays" type="number" className="input" /></div>
              <div><label className="label">Min lifetime $</label><input name="minLifetime" type="number" step="0.01" className="input" /></div>
            </div>
            <div><label className="label">Has ordered on</label><div className="flex flex-wrap gap-2 text-xs">{ORDER_CH.map((c) => <label key={c} className="flex items-center gap-1"><input type="checkbox" name="channelsUsed" value={c} />{CHANNEL_LABEL[c]}</label>)}</div></div>
            <div><label className="label">Has NEVER ordered on</label><div className="flex flex-wrap gap-2 text-xs">{ORDER_CH.map((c) => <label key={c} className="flex items-center gap-1"><input type="checkbox" name="channelsNotUsed" value={c} />{CHANNEL_LABEL[c]}</label>)}</div></div>
            <div><label className="label">Stores</label><div className="flex flex-wrap gap-2 text-xs">{viewer.locations.filter((l) => l.brandId === brandId).map((l) => <label key={l.id} className="flex items-center gap-1"><input type="checkbox" name="locationIds" value={l.id} />{l.name}</label>)}</div></div>
            <div><label className="label">Tier</label><div className="flex gap-2 text-xs">{["member", "regular", "vip"].map((t) => <label key={t} className="flex items-center gap-1"><input type="checkbox" name="tier" value={t} />{t}</label>)}</div></div>
            <button className="btn-primary w-full">Create & count</button>
          </form>
          <div className="card lg:col-span-2 overflow-x-auto">
            <h2 className="font-semibold mb-2">Segments · counts include only consented customers</h2>
            <table className="table"><thead><tr><th>Segment</th><th>Rules</th><th>Count</th><th>Counted</th></tr></thead>
              <tbody>{segs.map((s) => <tr key={s.id}><td className="font-medium">{s.name}{s.system && <Badge tone="info">built-in</Badge>}<div className="text-xs text-[#7a6a5c]">{s.description}</div></td><td className="text-xs font-mono">{JSON.stringify(s.rules)}</td><td className="font-semibold">{s.lastCount ?? "—"}</td><td className="text-xs">{s.lastCountedAt ? fmtDateTime(s.lastCountedAt) : "—"}</td></tr>)}</tbody></table>
          </div>
        </div>
      )}

      {tab === "inbox" && (
        <div className="card">
          <h2 className="font-semibold mb-2">Replies waiting · {inbox.length}</h2>
          {inbox.length === 0 ? <p className="text-sm text-[#7a6a5c]">Nothing waiting. Replies from WhatsApp and SMS land here; STOP is handled automatically.</p> : (
            <ul className="divide-y divide-[var(--line)]">
              {inbox.map(({ m, c }) => (
                <li key={m.id} className="py-3">
                  <div className="text-xs text-[#7a6a5c]">{fmtDateTime(m.createdAt)} · {m.channel} · {c?.name ?? "Unknown"} {m.to}{c ? ` · ${c.visits} visits · ${money(c.lifetimeCents)}` : ""}</div>
                  <div className="text-sm my-1">{m.body}</div>
                  <form action={replyInbox} className="flex gap-2"><input type="hidden" name="messageId" value={m.id} /><input name="body" className="input" placeholder="Reply (blank = mark handled)" /><button className="btn-primary btn-sm">Send</button></form>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Shell>
  );
}

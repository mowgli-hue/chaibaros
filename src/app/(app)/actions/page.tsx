import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { actionItems, inboxMessages } from "@/db/schema";
import { requireViewer, pickLocation, canManage } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { money } from "@/lib/dates";
import { mailConfigured } from "@/lib/mail-ingest";
import { triageConfigured, openActions } from "@/lib/triage";
import { situationBrief, latestBrief, syncStockActions, syncProblemActions } from "@/lib/brief";
import { markActionDone, snoozeAction, dismissAction, reopenAction, refreshActions, rebuildActions, addTask, regenerateBrief } from "@/actions/action-items";
import { answerBankQuery } from "@/actions/bank";
import { syncBankQueries } from "@/lib/bank-review";
import { ReplyBox } from "@/components/actions/reply-box";
import { AutoRefresh } from "@/components/auto-refresh";

/** One colour per kind, used on the card's left edge and badge; urgency decides the column. */
const KIND: Record<string, { label: string; color: string; bg: string }> = {
  payout_failed: { label: "Money stuck", color: "#b91c1c", bg: "#fef2f2" },
  bill: { label: "Bill", color: "#b45309", bg: "#fffbeb" },
  legal: { label: "Landlord / legal", color: "#7c3aed", bg: "#f5f3ff" },
  notice: { label: "Account", color: "#b45309", bg: "#fffbeb" },
  complaint: { label: "Complaint", color: "#be185d", bg: "#fdf2f8" },
  supplier: { label: "Supplier", color: "#0f766e", bg: "#f0fdfa" },
  kitchen: { label: "Kitchen · order", color: "#15803d", bg: "#f0fdf4" },
  problem: { label: "Store problem", color: "#c2410c", bg: "#fff7ed" },
  task: { label: "Task", color: "#1d4ed8", bg: "#eff6ff" },
  bank_query: { label: "Bank · why did this go out?", color: "#4338ca", bg: "#eef2ff" },
  franchisor: { label: "Franchisor · doesn't reconcile", color: "#9f1239", bg: "#fff1f2" },
  money_in: { label: "Money in", color: "#15803d", bg: "#f0fdf4" },
  review: { label: "Review", color: "#6b7280", bg: "#f9fafb" },
  info: { label: "FYI", color: "#6b7280", bg: "#f9fafb" },
};

export default async function ActionsPage({ searchParams }: { searchParams: Promise<{ location?: string; msg?: string; show?: string; add?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const active = pickLocation(viewer, sp.location);
  if (!active || !canManage(viewer, active.id)) redirect("/dashboard");
  const isOwner = viewer.isOwner || viewer.isFranchisor;
  const scopeIds = isOwner ? viewer.locations.map((l) => l.id) : viewer.locations.filter((l) => canManage(viewer, l.id)).map((l) => l.id);

  // Fold live operational state into the board, then read it.
  await Promise.all([syncStockActions(scopeIds), syncProblemActions(scopeIds), isOwner ? syncBankQueries(viewer.organizationIds) : Promise.resolve()]);
  const all = await openActions(isOwner ? undefined : scopeIds);
  const now = all.filter((a) => a.urgency === "now");
  const week = all.filter((a) => a.urgency === "week" && a.kind !== "bank_query");
  const bankWeek = all.filter((a) => a.urgency === "week" && a.kind === "bank_query").sort((a, b) => (b.amountCents ?? 0) - (a.amountCents ?? 0));
  const fyi = all.filter((a) => a.urgency === "fyi" && !["money_in", "info", "review"].includes(a.kind)); // reviews are answered automatically; they don't need a card each

  const briefScope = isOwner ? "owner" : active.id;
  let brief = await latestBrief(briefScope);
  if (triageConfigured()) { try { brief = (await situationBrief(briefScope, isOwner ? scopeIds : [active.id])) ?? brief; } catch { /* keep last */ } }

  const weekAgo = new Date(Date.now() - 7 * 86400e3);
  const [inflow] = await db.select({ n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${inboxMessages.amountCents}),0)::int` }).from(inboxMessages).where(and(eq(inboxMessages.kind, "etransfer_in"), gte(inboxMessages.receivedAt, weekAgo)));
  const [outflow] = await db.select({ n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${inboxMessages.amountCents}),0)::int` }).from(inboxMessages).where(and(eq(inboxMessages.kind, "etransfer_out"), gte(inboxMessages.receivedAt, weekAgo), sql`coalesce((${inboxMessages.parsed}->>'personal')::boolean, false) = false`));
  const [pendingCount] = await db.select({ n: sql<number>`count(*)::int` }).from(inboxMessages).where(sql`${inboxMessages.processedAt} is null`);
  const recentDone = sp.show === "done" ? await db.query.actionItems.findMany({ where: eq(actionItems.status, "done"), orderBy: [desc(actionItems.resolvedAt)], limit: 50 }) : [];
  const locName = new Map(viewer.locations.map((l) => [l.id, l.name]));
  const owed = [...now, ...week].filter((a) => a.kind === "bill" && a.amountCents).reduce((s, a) => s + (a.amountCents ?? 0), 0);
  const stuck = now.filter((a) => a.kind === "payout_failed").reduce((s, a) => s + (a.amountCents ?? 0), 0);
  const kitchen = all.filter((a) => a.kind === "kitchen").length;
  const q = `?location=${active.id}`;
  const locationsForOrg = (orgId: string) => viewer.locations.filter((l) => l.organizationId === orgId).map((l) => ({ id: l.id, name: l.name }));
  const bankOpen = all.filter((a) => a.kind === "bank_query" || a.kind === "franchisor");
  const bankAsk = bankOpen.filter((a) => a.kind === "bank_query").reduce((s, a) => s + (a.amountCents ?? 0), 0);

  return (
    <Shell viewer={viewer} locationId={active.id}>
      {pendingCount?.n > 0 && <AutoRefresh seconds={45} />}
      <PageTitle
        title="Actions"
        subtitle={!mailConfigured() ? "Connect the mailbox and this fills itself." : triageConfigured() ? "Mail, kitchen stock and staff problems, read and sorted into what to do. Each card: what happened, what to do, reply ready." : <>Rules only — add <code>ANTHROPIC_API_KEY</code> for the agent to read and draft.</>}
        actions={<div className="flex gap-2">{isOwner && <form action={rebuildActions}><button className="btn-secondary btn-sm" title="Re-read every message">Rebuild</button></form>}<Link href={`/actions${q}&add=1`} className="btn-secondary btn-sm">Add task</Link><form action={refreshActions}><button className="btn-primary btn-sm">Check mail now</button></form></div>}
      />
      {sp.msg && <div className="mb-4 rounded-lg bg-[#eef2ff] text-[#1e3a8a] text-[13px] px-4 py-2">{sp.msg}</div>}
      {pendingCount?.n > 0 && <div className="mb-4 text-[13px] text-[#6b7280]">{pendingCount.n} messages still being read — this page refreshes itself.</div>}

      {brief && (
        <section className="mb-6 rounded-xl border border-[#e5e7eb] bg-white p-5" style={{ borderLeft: "4px solid #111827" }}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-semibold">What's going on</h2>
            <form action={regenerateBrief} className="flex items-center gap-2 text-[12px] text-[#9ca3af]"><input type="hidden" name="scope" value={briefScope} /><span>{brief.generatedAt.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" })}</span><button className="underline">refresh</button></form>
          </div>
          <p className="text-[14.5px] leading-relaxed text-[#111827] mt-2">{brief.text}</p>
        </section>
      )}

      {sp.add && (
        <form action={addTask} className="card mb-6 grid gap-3 md:grid-cols-6 items-end">
          <div className="md:col-span-6 flex items-baseline justify-between"><h2 className="font-semibold">Add a task</h2><Link href={`/actions${q}`} className="text-[13px] underline">Cancel</Link></div>
          <div className="md:col-span-3"><label className="label">What</label><input name="title" className="input" placeholder="Order milk crates from Karam · Call landlord back" required autoFocus /></div>
          <div><label className="label">Kind</label><select name="kind" className="input" defaultValue="task"><option value="task">Task</option><option value="kitchen">Kitchen / order</option><option value="bill">Bill</option><option value="legal">Landlord / legal</option></select></div>
          <div><label className="label">When</label><select name="urgency" className="input" defaultValue="week"><option value="now">Now</option><option value="week">This week</option><option value="fyi">Someday</option></select></div>
          <div><label className="label">Due</label><input name="dueDate" type="date" className="input" /></div>
          <div className="md:col-span-3"><label className="label">Store</label><select name="locationId" className="input" defaultValue={active.id}><option value="">All stores</option>{viewer.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
          <div className="md:col-span-3"><label className="label">Notes</label><input name="detail" className="input" placeholder="optional" /></div>
          <div className="md:col-span-6"><button className="btn-primary">Add to board</button></div>
        </form>
      )}

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-5 mb-6">
        <Tile label="Needs you now" value={String(now.length)} color="#b91c1c" sub={stuck ? `${money(stuck)} of payouts stuck` : "nothing urgent"} />
        <Tile label="This week" value={String(week.length)} color="#b45309" sub={owed ? `${money(owed)} in open bills` : "no open bills"} />
        <Tile label="Kitchen to order" value={String(kitchen)} color="#15803d" sub={kitchen ? "below par" : "stock fine"} />
        <Tile label="Money in · 7d" value={money(inflow?.cents ?? 0)} color="#15803d" sub={`${inflow?.n ?? 0} e-Transfers`} />
        {isOwner && bankOpen.length > 0 ? <Tile label="Bank · explain" value={String(bankOpen.length)} color="#4338ca" sub={`${money(bankAsk)} went out unexplained`} /> : <Tile label="Paid out · 7d" value={money(outflow?.cents ?? 0)} color="#1d4ed8" sub={`${outflow?.n ?? 0} to vendors`} />}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Column title="Now" color="#b91c1c" items={now} empty="Nothing urgent." locName={locName} locationsForOrg={locationsForOrg} />
        <Column title="This week" color="#b45309" items={week} empty="Nothing due." locName={locName} locationsForOrg={locationsForOrg} />
        <Column title="Worth knowing" color="#6b7280" items={fyi} empty="Quiet." locName={locName} compact />
      </div>

      <div className="mt-6 text-[13px] text-[#6b7280]">
        {isOwner && bankWeek.length > 0 && (
        <section className="mt-8">
          <h2 className="font-semibold text-[14px] mb-1 flex items-center gap-2"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: "#4338ca" }} />Payments to explain <span className="text-[#9ca3af] font-normal">{bankWeek.length} · {money(bankWeek.reduce((t, a) => t + (a.amountCents ?? 0), 0))}</span></h2>
          <p className="text-[12.5px] text-[#6b7280] mb-3">Money that left the bank account with no rule to explain it — mostly e-Transfers. Say what each payee is once; from then on it&apos;s categorised automatically and only new names come back here.</p>
          <div className="rounded-xl border border-[#e5e7eb] bg-white divide-y divide-[#f1f5f9]">
            {bankWeek.map((a) => (
              <div key={a.id} className="px-4 py-2.5">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-medium text-[14px]">{a.counterparty}</span>
                  <span className="text-[13px] tabular-nums">{money(a.amountCents ?? 0)}</span>
                  <span className="text-[12px] text-[#6b7280]">{a.occurrences > 1 ? `${a.occurrences} payments` : "1 payment"}{a.detail?.includes("⚠") ? " · ⚠ possible double payment" : ""}</span>
                  <span className="ml-auto text-[12px] text-[#9ca3af]">{a.detail?.replace(/^Last \d+ of \d+: /, "").split(". ⚠")[0]}</span>
                </div>
                {a.counterparty && <BankAnswer a={a} locations={locationsForOrg(a.dedupeKey.split(":")[1])} />}
              </div>
            ))}
          </div>
        </section>
      )}

      {sp.show === "done" ? <Link href={`/actions${q}`} className="underline">Hide done</Link> : <Link href={`/actions${q}&show=done`} className="underline">Show recently done</Link>}
        {" · "}<Link href={`/inbox${q}`} className="underline">Raw mail log</Link>
      </div>
      {recentDone.length > 0 && (
        <ul className="mt-3 text-[13px] divide-y divide-[#f3f4f6] card !p-0">
          {recentDone.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-5 py-2 opacity-70">
              <span className="line-through truncate">{a.title}</span>
              <span className="ml-auto text-[#9ca3af] whitespace-nowrap">{a.resolvedAt?.toLocaleDateString("en-CA", { month: "short", day: "numeric" })}</span>
              <form action={reopenAction}><input type="hidden" name="id" value={a.id} /><button className="underline">Reopen</button></form>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

function Column({ title, color, items, empty, locName, compact, locationsForOrg = () => [] }: { title: string; color: string; items: Awaited<ReturnType<typeof openActions>>; empty: string; locName: Map<string, string>; compact?: boolean; locationsForOrg?: (orgId: string) => Array<{ id: string; name: string }> }) {
  return (
    <section>
      <h2 className="font-semibold text-[14px] mb-2 flex items-center gap-2"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color }} />{title} <span className="text-[#9ca3af] font-normal">{items.length}</span></h2>
      {items.length === 0 ? <div className="rounded-xl border border-dashed border-[#e5e7eb] p-4 text-[13px] text-[#9ca3af]">{empty}</div> : (
        <div className="space-y-2">
          {items.map((a) => {
            const k = KIND[a.kind] ?? KIND.info;
            const overdue = a.dueDate && a.dueDate < new Date().toISOString().slice(0, 10);
            return (
              <div key={a.id} className="rounded-xl border border-[#e5e7eb] bg-white p-3.5" style={{ borderLeft: `4px solid ${k.color}` }}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px]">
                  <span className="rounded-md px-1.5 py-0.5 font-semibold" style={{ color: k.color, background: k.bg }}>{k.label}</span>
                  {a.locationId && <span className="text-[#6b7280]">{locName.get(a.locationId) ?? ""}</span>}
                  {a.occurrences > 1 && <span className="text-[#6b7280]">· {a.occurrences}×</span>}
                  {a.dueDate && <span className={overdue ? "text-red-700 font-medium" : "text-[#6b7280]"}>· {overdue ? "overdue " : "due "}{a.dueDate}</span>}
                  <span className="ml-auto text-[#9ca3af]">{a.lastSeenAt.toLocaleDateString("en-CA", { month: "short", day: "numeric" })}</span>
                </div>
                <div className="font-medium text-[14px] mt-1.5 leading-snug">{a.title}{a.amountCents && !a.title.includes("$") ? <span className="text-[#6b7280]"> · {money(a.amountCents)}</span> : null}</div>
                {!compact && a.detail && <p className="text-[12.5px] text-[#4b5563] mt-1">{a.detail}</p>}
                {a.suggestedAction && <p className="text-[12.5px] mt-1.5"><span className="font-semibold">Do:</span> {a.suggestedAction}</p>}
                {a.suggestedReply && <ReplyBox reply={a.suggestedReply} subject={a.lastSubject} />}
                {a.kind === "bank_query" && a.counterparty && <BankAnswer a={a} locations={locationsForOrg(a.dedupeKey.split(":")[1])} />}
                <div className="flex items-center gap-2 mt-2.5">
                  <form action={markActionDone}><input type="hidden" name="id" value={a.id} /><button className="btn-primary btn-sm">Done</button></form>
                  <form action={snoozeAction}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="days" value="3" /><button className="btn-secondary btn-sm">Later</button></form>
                  <form action={dismissAction} className="ml-auto"><input type="hidden" name="id" value={a.id} /><button className="text-[12px] text-[#9ca3af] hover:underline">Not relevant</button></form>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

const ANSWER_CATS: Array<[string, string]> = [["supplies", "Food & supplies"], ["rent", "Rent"], ["payroll", "Payroll (staff / contractor)"], ["repairs", "Repairs, equipment & build-out"], ["utilities", "Utilities"], ["insurance", "Insurance"], ["tax_cra", "Tax & remittances"], ["franchise_fees", "Franchise fees"], ["loan_lease", "Loan / lease"], ["marketing", "Marketing"], ["software", "Software & subscriptions"], ["transfer", "Transfer to another of our accounts"], ["owner_draw", "Owner draw / shareholder"], ["other_expense", "Other business expense"]];

function BankAnswer({ a, locations }: { a: Awaited<ReturnType<typeof openActions>>[number]; locations: Array<{ id: string; name: string }> }) {
  return (
    <details className="mt-2"><summary className="cursor-pointer text-[12.5px] font-semibold text-[#4338ca]">Answer — what was this?</summary>
    <form action={answerBankQuery} className="mt-2 rounded-lg bg-[#f8fafc] border border-[#e5e7eb] p-2.5 grid gap-2 sm:grid-cols-[1fr_1fr] text-[12.5px]">
      <input type="hidden" name="id" value={a.id} />
      <label className="grid gap-1"><span className="text-[11px] font-semibold text-[#6b7280]">What is it?</span><select name="category" className="input !py-1" required defaultValue="">{[<option key="" value="" disabled>Choose…</option>, ...ANSWER_CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)]}</select></label>
      <label className="grid gap-1"><span className="text-[11px] font-semibold text-[#6b7280]">Which store?</span><select name="locationId" className="input !py-1" defaultValue=""><option value="">All / head office</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label className="grid gap-1"><span className="text-[11px] font-semibold text-[#6b7280]">Who / what it&apos;s for</span><input name="counterparty" className="input !py-1" defaultValue={a.counterparty ?? ""} placeholder="e.g. Vanshi Foods — dairy supplier" /></label>
      <label className="grid gap-1"><span className="text-[11px] font-semibold text-[#6b7280]">Note (optional)</span><input name="note" className="input !py-1" placeholder="e.g. deposit for the Kings Cross fridge" /></label>
      <div className="sm:col-span-2 flex items-center justify-between gap-2">
        <label className="flex items-center gap-1.5 text-[12px] text-[#4b5563]"><input type="checkbox" name="makeRule" value="on" defaultChecked /> Remember this payee — explain it automatically next time</label>
        <button className="btn-primary btn-sm">Save answer</button>
      </div>
    </form>
    </details>
  );
}

function Tile({ label, value, sub, color }: { label: string; value: string; sub?: string; color: string }) {
  return (
    <div className="rounded-xl border border-[#e5e7eb] bg-white p-4" style={{ borderTop: `3px solid ${color}` }}>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]">{label}</div>
      <div className="text-[24px] font-semibold tracking-tight leading-tight mt-1" style={{ color }}>{value}</div>
      {sub && <div className="text-[12px] text-[#6b7280] mt-0.5">{sub}</div>}
    </div>
  );
}

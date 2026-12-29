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
import { markActionDone, snoozeAction, dismissAction, reopenAction, refreshActions, rebuildActions } from "@/actions/action-items";
import { ReplyBox } from "@/components/actions/reply-box";

const KIND: Record<string, { label: string; tone: "bad" | "warn" | "good" | "info" | "neutral" }> = {
  payout_failed: { label: "Money stuck", tone: "bad" }, bill: { label: "Bill", tone: "warn" }, legal: { label: "Landlord / legal", tone: "warn" }, notice: { label: "Account notice", tone: "warn" },
  complaint: { label: "Complaint", tone: "warn" }, supplier: { label: "Supplier", tone: "neutral" }, money_in: { label: "Money in", tone: "good" }, review: { label: "Review", tone: "neutral" }, info: { label: "FYI", tone: "neutral" },
};

export default async function ActionsPage({ searchParams }: { searchParams: Promise<{ location?: string; msg?: string; show?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const active = pickLocation(viewer, sp.location);
  if (!active || !canManage(viewer, active.id)) redirect("/dashboard");
  const isOwner = viewer.isOwner || viewer.isFranchisor;
  const scope = isOwner ? undefined : viewer.locations.filter((l) => canManage(viewer, l.id)).map((l) => l.id);
  const all = await openActions(scope);
  const now = all.filter((a) => a.urgency === "now");
  const week = all.filter((a) => a.urgency === "week");
  const fyi = all.filter((a) => a.urgency === "fyi" && a.kind !== "money_in" && a.kind !== "info");
  const weekAgo = new Date(Date.now() - 7 * 86400e3);
  const [inflow] = await db.select({ n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${inboxMessages.amountCents}),0)::int` }).from(inboxMessages).where(and(eq(inboxMessages.kind, "etransfer_in"), gte(inboxMessages.receivedAt, weekAgo)));
  const [outflow] = await db.select({ n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${inboxMessages.amountCents}),0)::int` }).from(inboxMessages).where(and(eq(inboxMessages.kind, "etransfer_out"), gte(inboxMessages.receivedAt, weekAgo), sql`coalesce((${inboxMessages.parsed}->>'personal')::boolean, false) = false`));
  const [pendingCount] = await db.select({ n: sql<number>`count(*)::int` }).from(inboxMessages).where(sql`${inboxMessages.processedAt} is null`);
  const recentDone = sp.show === "done" ? await db.query.actionItems.findMany({ where: eq(actionItems.status, "done"), orderBy: [desc(actionItems.resolvedAt)], limit: 50 }) : [];
  const locName = new Map(viewer.locations.map((l) => [l.id, l.name]));
  const owed = [...now, ...week].filter((a) => a.kind === "bill" && a.amountCents).reduce((s, a) => s + (a.amountCents ?? 0), 0);
  const stuck = now.filter((a) => a.kind === "payout_failed").reduce((s, a) => s + (a.amountCents ?? 0), 0);

  return (
    <Shell viewer={viewer} locationId={active.id}>
      <PageTitle
        title="Actions"
        subtitle={!mailConfigured() ? "Connect the mailbox (GMAIL_USER / GMAIL_APP_PASSWORD) and this fills itself." : triageConfigured() ? "Read from the mailbox and the feeds; each card says what happened, what to do, and has the reply ready." : <>Rules-based for now — add <code>ANTHROPIC_API_KEY</code> in Railway and the agent reads every email, writes the summary and drafts the reply.</>}
        actions={<div className="flex gap-2">{isOwner && <form action={rebuildActions}><button className="btn-secondary btn-sm" title="Re-read every message with the current rules">Rebuild</button></form>}<form action={refreshActions}><button className="btn-primary btn-sm">Check mail now</button></form></div>}
      />
      {sp.msg && <div className="mb-4 rounded-lg bg-[#eef2ff] text-[#1e3a8a] text-[13px] px-4 py-2">{sp.msg}</div>}
      {pendingCount?.n > 0 && <div className="mb-4 text-[13px] text-[#6b7280]">{pendingCount.n} messages still being read — refresh in a minute.</div>}

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4 mb-6">
        <Tile label="Needs you now" value={String(now.length)} tone={now.length ? "bad" : undefined} sub={stuck ? `${money(stuck)} of payouts stuck` : "nothing urgent"} />
        <Tile label="This week" value={String(week.length)} sub={owed ? `${money(owed)} in open bills` : "no open bills"} />
        <Tile label="Money in · 7 days" value={money(inflow?.cents ?? 0)} sub={`${inflow?.n ?? 0} e-Transfers received`} />
        <Tile label="Paid out · 7 days" value={money(outflow?.cents ?? 0)} sub={`${outflow?.n ?? 0} business e-Transfers (wages excluded)`} />
      </div>

      <Section title="Needs you now" items={now} empty="Nothing urgent." locName={locName} />
      <Section title="This week" items={week} empty="Nothing due this week." locName={locName} />
      <Section title="Worth knowing" items={fyi} empty="Quiet." locName={locName} compact />

      <div className="mt-6 text-[13px] text-[#6b7280]">
        {sp.show === "done" ? <Link href={`/actions?location=${active.id}`} className="underline">Hide done</Link> : <Link href={`/actions?location=${active.id}&show=done`} className="underline">Show recently done</Link>}
        {" · "}<Link href={`/inbox?location=${active.id}`} className="underline">Raw mail log</Link>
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

function Section({ title, items, empty, locName, compact }: { title: string; items: Awaited<ReturnType<typeof openActions>>; empty: string; locName: Map<string, string>; compact?: boolean }) {
  return (
    <section className="mb-6">
      <h2 className="font-semibold text-[15px] mb-2">{title} <span className="text-[#9ca3af] font-normal">{items.length}</span></h2>
      {items.length === 0 ? <div className="card text-sm text-[#6b7280]">{empty}</div> : (
        <div className="space-y-2">
          {items.map((a) => {
            const k = KIND[a.kind] ?? KIND.info;
            return (
              <div key={a.id} className="card !py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={k.tone}>{k.label}</Badge>
                      {a.locationId && <span className="text-[12px] text-[#6b7280]">{locName.get(a.locationId) ?? ""}</span>}
                      {a.occurrences > 1 && <span className="text-[12px] text-[#6b7280]">· {a.occurrences} emails</span>}
                      {a.dueDate && <span className="text-[12px] text-amber-800">· due {a.dueDate}</span>}
                      <span className="ml-auto text-[12px] text-[#9ca3af]">{a.lastSeenAt.toLocaleDateString("en-CA", { month: "short", day: "numeric" })}</span>
                    </div>
                    <div className="font-medium mt-1">{a.title}{a.amountCents && !a.title.includes("$") ? <span className="text-[#6b7280]"> · {money(a.amountCents)}</span> : null}</div>
                    {!compact && a.detail && <p className="text-[13px] text-[#374151] mt-1">{a.detail}</p>}
                    {a.suggestedAction && <p className="text-[13px] mt-1"><span className="font-semibold">Do:</span> {a.suggestedAction}</p>}
                    {a.suggestedReply && <ReplyBox reply={a.suggestedReply} subject={a.lastSubject} />}
                  </div>
                  <div className="flex flex-col gap-1 shrink-0">
                    <form action={markActionDone}><input type="hidden" name="id" value={a.id} /><button className="btn-primary btn-sm w-full">Done</button></form>
                    <form action={snoozeAction}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="days" value="3" /><button className="btn-secondary btn-sm w-full">Later</button></form>
                    <form action={dismissAction}><input type="hidden" name="id" value={a.id} /><button className="text-[12px] text-[#9ca3af] hover:underline">Not relevant</button></form>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "bad" }) {
  return (
    <div className="card !p-4">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]">{label}</div>
      <div className={`text-[24px] font-semibold tracking-tight leading-tight mt-1 ${tone === "bad" ? "text-red-700" : ""}`}>{value}</div>
      {sub && <div className="text-[12px] text-[#6b7280] mt-0.5">{sub}</div>}
    </div>
  );
}

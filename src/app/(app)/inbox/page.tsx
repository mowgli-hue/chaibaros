import Link from "next/link";
import { redirect } from "next/navigation";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { inboxMessages } from "@/db/schema";
import { requireViewer, pickLocation } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { money } from "@/lib/dates";
import { mailConfigured } from "@/lib/mail-ingest";
import { fetchMailNow, reclassifyInbox } from "@/actions/inbox";

const KIND_LABEL: Record<string, string> = {
  uber_statement: "Uber Eats statement", doordash_payout: "DoorDash payout", skip_statement: "Skip statement",
  etransfer_in: "e-Transfer in", etransfer_out: "e-Transfer out", invoice: "Invoice", review_alert: "Review", platform_notice: "Platform notice", other: "Other",
};
const MONEY_KINDS = ["uber_statement", "doordash_payout", "skip_statement", "etransfer_in", "etransfer_out", "invoice"];

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ location?: string; kind?: string; msg?: string; people?: string }> }) {
  const viewer = await requireViewer();
  if (!viewer.isOwner && !viewer.isFranchisor) redirect("/dashboard");
  const sp = await searchParams;
  const active = pickLocation(viewer, sp.location);
  const kinds = sp.kind ? [sp.kind] : MONEY_KINDS;
  const all = await db.query.inboxMessages.findMany({
    where: inArray(inboxMessages.kind, kinds as (typeof inboxMessages.kind.enumValues)[number][]),
    orderBy: [desc(inboxMessages.receivedAt)],
    limit: 400,
  });
  // Transfers to individuals are usually wages, which live in QuickBooks: hidden unless asked for.
  const showPeople = sp.people === "1";
  const isPersonal = (m: (typeof all)[number]) => m.kind === "etransfer_out" && (m.parsed as { personal?: boolean })?.personal === true;
  const hiddenPeople = all.filter(isPersonal).length;
  const rows = (showPeople ? all : all.filter((m) => !isPersonal(m))).slice(0, 200);
  const counts = await db.select({ kind: inboxMessages.kind, n: sql<number>`count(*)::int`, cents: sql<number>`coalesce(sum(${inboxMessages.amountCents}),0)::int` }).from(inboxMessages).groupBy(inboxMessages.kind);
  const locNames = new Map(viewer.locations.map((l) => [l.id, l.name]));
  const q = active ? `?location=${active.id}` : "";

  return (
    <Shell viewer={viewer} locationId={active?.id ?? null}>
      <PageTitle
        title="Inbox"
        subtitle={mailConfigured() ? "Money mail from thechaibarbc@gmail.com, read every 15 minutes: platform statements, e-Transfers, supplier invoices." : "Not connected yet: add GMAIL_USER and GMAIL_APP_PASSWORD in Railway and this fills itself."}
        actions={<div className="flex gap-2"><form action={reclassifyInbox}><button className="btn-secondary btn-sm">Re-classify</button></form><form action={fetchMailNow}><button className="btn-primary btn-sm">Fetch now</button></form></div>}
      />
      {sp.msg && <div className="mb-4 rounded-lg bg-[#eef2ff] text-[#1e3a8a] text-[13px] px-4 py-2">{sp.msg}</div>}
      {hiddenPeople > 0 && !showPeople && <div className="mb-4 text-[13px] text-[#6b7280]">{hiddenPeople} e-Transfers to individuals are hidden (wages belong in QuickBooks). <Link className="underline" href={`/inbox${q}${q ? "&" : "?"}people=1${sp.kind ? `&kind=${sp.kind}` : ""}`}>Show them</Link>.</div>}

      <div className="flex flex-wrap gap-2 mb-5">
        <Link href={`/inbox${q}`} className={`btn-secondary btn-sm ${!sp.kind ? "!bg-[#111827] !text-white" : ""}`}>Money</Link>
        {counts.sort((a, b) => b.n - a.n).map((c) => (
          <Link key={c.kind} href={`/inbox${q}${q ? "&" : "?"}kind=${c.kind}`} className={`btn-secondary btn-sm ${sp.kind === c.kind ? "!bg-[#111827] !text-white" : ""}`}>
            {KIND_LABEL[c.kind] ?? c.kind} <span className="text-[#9ca3af] ml-1">{c.n}</span>{c.cents ? <span className="text-[#6b7280] ml-1">· {money(c.cents)}</span> : null}
          </Link>
        ))}
      </div>

      <div className="card !p-0 overflow-x-auto">
        <table className="table [&_td]:px-5 [&_th]:px-5 [&_td]:py-2.5">
          <thead><tr><th>When</th><th>Kind</th><th>From / counterparty</th><th>Subject</th><th>Store</th><th className="text-right">Amount</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={6} className="text-[#6b7280] py-8 text-center">{mailConfigured() ? "Nothing yet — press Fetch now." : "Waiting for the Gmail connection."}</td></tr>}
            {rows.map((m) => (
              <tr key={m.id}>
                <td className="whitespace-nowrap text-[13px]">{m.receivedAt.toLocaleDateString("en-CA", { month: "short", day: "numeric" })} <span className="text-[#9ca3af]">{m.receivedAt.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" })}</span></td>
                <td><Badge tone={m.kind === "etransfer_in" || m.kind === "uber_statement" || m.kind === "doordash_payout" || m.kind === "skip_statement" ? "good" : m.kind === "invoice" || m.kind === "etransfer_out" ? "warn" : "neutral"}>{KIND_LABEL[m.kind] ?? m.kind}</Badge>{(m.parsed as { failed?: boolean })?.failed && <Badge tone="bad">failed</Badge>}</td>
                <td className="text-[13px]"><div className="font-medium">{m.counterparty ?? m.fromName ?? m.fromAddress}</div><div className="text-[12px] text-[#9ca3af]">{m.fromAddress}</div></td>
                <td className="text-[13px] max-w-[360px] truncate" title={m.subject ?? ""}>{m.subject}{m.attachments.length > 0 && <span className="text-[#9ca3af]"> · {m.attachments.length} file{m.attachments.length > 1 ? "s" : ""}</span>}</td>
                <td className="text-[13px]">{m.locationId ? locNames.get(m.locationId) ?? "—" : <span className="text-[#9ca3af]">—</span>}</td>
                <td className="text-right whitespace-nowrap font-medium">{m.amountCents != null ? money(m.amountCents) : <span className="text-[#9ca3af]">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}

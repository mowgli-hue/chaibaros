import Link from "next/link";
import { redirect } from "next/navigation";
import { requireViewer, pickLocation, canManage } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { ISSUE_CATEGORIES, ISSUE_STATUS_LABEL, listIssues } from "@/lib/issues";
import { reopenIssue, resolveIssue, takeIssue } from "@/actions/issues";
import { fmtDateTime } from "@/lib/dates";

export default async function IssuesPage({ searchParams }: { searchParams: Promise<{ location?: string; show?: string }> }) {
  const viewer = await requireViewer();
  const { location, show } = await searchParams;
  const managed = viewer.locations.filter((l) => canManage(viewer, l.id) || l.role === "shift_lead");
  if (managed.length === 0) redirect("/dashboard");
  const active = location === "all" ? null : pickLocation(viewer, location);
  const scope = active ? [active.id] : managed.map((l) => l.id);
  const resolvedView = show === "resolved";
  const rows = await listIssues(scope, { status: resolvedView ? ["resolved"] : ["open", "in_progress"] });
  const cat = (v: string) => ISSUE_CATEGORIES.find((c) => c.value === v)?.label ?? v;
  const q = active ? `location=${active.id}` : "location=all";

  return (
    <Shell viewer={viewer} locationId={active?.id ?? null}>
      <PageTitle
        title={`Problems${active ? ` · ${active.name}` : " · all stores"}`}
        subtitle="Reported by the team from their phones. Take it, fix it, mark it resolved — the reporter is told each step."
        actions={
          <div className="flex gap-1 text-sm">
            <Link href={`/issues?${q}`} className={`px-3 py-1.5 rounded-lg ${!resolvedView ? "bg-[var(--chai)] text-white" : "border border-[var(--line)]"}`}>Open</Link>
            <Link href={`/issues?${q}&show=resolved`} className={`px-3 py-1.5 rounded-lg ${resolvedView ? "bg-[var(--chai)] text-white" : "border border-[var(--line)]"}`}>Resolved</Link>
            {managed.length > 1 && <Link href={`/issues?location=${active ? "all" : managed[0].id}`} className="px-3 py-1.5 rounded-lg border border-[var(--line)]">{active ? "All stores" : "One store"}</Link>}
          </div>
        }
      />

      {rows.length === 0 ? (
        <div className="card text-sm text-[#6b7280]">{resolvedView ? "Nothing resolved yet." : "No open problems. 🎉"}</div>
      ) : (
        <ul className="space-y-3">
          {rows.map((i) => (
            <li key={i.id} className={`card !p-4 ${i.priority === "urgent" && i.status !== "resolved" ? "!border-red-300" : ""}`}>
              <div className="flex flex-wrap items-start gap-3">
                <div className="flex-1 min-w-[240px]">
                  <div className="flex items-center gap-2 flex-wrap">
                    {i.priority === "urgent" && i.status !== "resolved" && <Badge tone="bad">URGENT</Badge>}
                    <span className="font-semibold text-[15px]">{i.title}</span>
                    <Badge tone={i.status === "resolved" ? "good" : i.status === "in_progress" ? "info" : "warn"}>{ISSUE_STATUS_LABEL[i.status]}</Badge>
                  </div>
                  <div className="text-xs text-[#6b7280] mt-1">{i.location.name} · {cat(i.category)} · {i.reporter?.name ?? "—"} · {fmtDateTime(i.createdAt)}{i.assignee ? ` · handled by ${i.assignee.name}` : ""}</div>
                  {i.details && <p className="text-sm mt-2 whitespace-pre-wrap">{i.details}</p>}
                  {i.resolutionNote && <p className="text-sm mt-2 text-green-900 bg-green-50 rounded-lg px-3 py-2">Resolved: {i.resolutionNote}</p>}
                </div>
                {canManage(viewer, i.locationId) && (
                  <div className="flex flex-col gap-2 min-w-[220px]">
                    {i.status === "open" && <form action={takeIssue}><input type="hidden" name="id" value={i.id} /><button className="btn-secondary btn-sm w-full">I&apos;m on it</button></form>}
                    {i.status !== "resolved" && (
                      <form action={resolveIssue} className="flex gap-1">
                        <input type="hidden" name="id" value={i.id} />
                        <input name="note" className="input !py-1 !text-sm" placeholder="What was done (optional)" />
                        <button className="btn-primary btn-sm whitespace-nowrap">Resolved</button>
                      </form>
                    )}
                    {i.status === "resolved" && <form action={reopenIssue}><input type="hidden" name="id" value={i.id} /><button className="btn-secondary btn-sm w-full">Reopen</button></form>}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

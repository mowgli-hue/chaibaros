import { requireViewer } from "@/lib/access";
import { AppShell, Card, Chip, Notice } from "@/components/app/shell";
import { StorePicker } from "@/components/app/store-picker";
import { ISSUE_CATEGORIES, ISSUE_STATUS_LABEL, myIssues } from "@/lib/issues";
import { reportIssue } from "@/actions/staff-app";
import { fmtDateTime } from "@/lib/dates";

export default async function ReportPage({ searchParams }: { searchParams: Promise<{ sent?: string }> }) {
  const viewer = await requireViewer();
  const { sent } = await searchParams;
  const mine = await myIssues(viewer.id, 15);

  return (
    <AppShell viewer={viewer} active="/app/report" title="Report a problem" subtitle="Managers are notified instantly">
      {sent && <Notice>Sent. Your manager has been notified — you&apos;ll see the status below.</Notice>}
      <form action={reportIssue} className="space-y-4 md:col-span-2 md:max-w-2xl">
        <Card title="Which store?">
          <StorePicker stores={viewer.locations.map((l) => ({ id: l.id, name: l.name, city: l.city }))} />
        </Card>
        <Card title="What kind of problem?">
          <div className="grid grid-cols-2 gap-2">
            {ISSUE_CATEGORIES.map((c, i) => (
              <label key={c.value} className="rounded-xl border border-[#d1d5db] px-3 py-2.5 has-[:checked]:border-[#111827] has-[:checked]:bg-[#eef2ff] cursor-pointer">
                <input type="radio" name="category" value={c.value} defaultChecked={i === 0} className="sr-only" />
                <div className="text-[15px] font-medium">{c.label}</div>
                {c.hint && <div className="text-[12px] text-[#6b7280] leading-snug">{c.hint}</div>}
              </label>
            ))}
          </div>
        </Card>
        <Card title="What&apos;s wrong?">
          <input name="title" required minLength={3} maxLength={140} placeholder="e.g. Grinder not working" className="w-full rounded-xl border border-[#d1d5db] px-3 py-3 text-[17px] bg-white" />
          <textarea name="details" rows={3} maxLength={2000} placeholder="Anything else that helps (optional)" className="mt-2 w-full rounded-xl border border-[#d1d5db] px-3 py-2.5 text-[15px] bg-white" />
          <label className="mt-3 flex items-center gap-3 text-[15px]"><input type="checkbox" name="urgent" className="h-6 w-6 accent-red-700" /> Urgent — we can&apos;t serve properly until this is fixed</label>
        </Card>
        <button className="w-full rounded-xl bg-[#111827] text-white text-[17px] font-semibold py-4">Send to manager</button>
      </form>

      {mine.length > 0 && (
        <Card title="My reports">
          <ul className="divide-y divide-[#eef0f3]">
            {mine.map((i) => (
              <li key={i.id} className="py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[16px] font-medium truncate">{i.title}</div>
                    <div className="text-[13px] text-[#6b7280]">{i.location.name} · {fmtDateTime(i.createdAt)}</div>
                  </div>
                  <Chip tone={i.status === "resolved" ? "ok" : i.status === "in_progress" ? "info" : i.priority === "urgent" ? "bad" : "warn"}>{ISSUE_STATUS_LABEL[i.status]}</Chip>
                </div>
                {i.resolutionNote && <div className="mt-1 text-[14px] text-[#4b5563]">↳ {i.resolutionNote}</div>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </AppShell>
  );
}

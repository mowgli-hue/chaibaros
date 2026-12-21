import { eq } from "drizzle-orm";
import { requireViewer } from "@/lib/access";
import { AppShell, Card, Notice } from "@/components/app/shell";
import { db } from "@/db";
import { availability } from "@/db/schema";
import { saveAvailability } from "@/actions/staff-app";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const toTime = (min: number) => `${String(Math.floor((min % 1440) / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

export default async function AvailabilityPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const viewer = await requireViewer();
  const { saved } = await searchParams;
  const rows = await db.select().from(availability).where(eq(availability.userId, viewer.id));
  const byDay = new Map(rows.map((r) => [r.weekday, r]));
  const home = viewer.locations[0];
  const opens = home?.opensAt ?? "07:00", closes = home?.closesAt ?? "02:30";
  const overnight = closes <= opens;
  const note = rows.find((r) => r.note)?.note ?? "";

  return (
    <AppShell viewer={viewer} active="/app/availability" title="My availability" subtitle="When can you work?">
      {saved && <Notice>Saved. Your manager sees this when building the schedule.</Notice>}
      <form action={saveAvailability} className="space-y-4 md:col-span-2 md:max-w-2xl">
        <Card>
          <ul className="divide-y divide-[#eef0f3]">
            {ORDER.map((d) => {
              const r = byDay.get(d);
              return (
                <li key={d} className="py-3">
                  <label className="flex items-center gap-3">
                    <input type="checkbox" name={`on_${d}`} defaultChecked={Boolean(r)} className="h-6 w-6 accent-[#111827]" />
                    <span className="text-[17px] font-medium">{DAYS[d]}</span>
                  </label>
                  <div className="mt-2 ml-9 flex items-center gap-2 text-[15px]">
                    <input type="time" name={`from_${d}`} defaultValue={r ? toTime(r.startMin) : opens} className="rounded-lg border border-[#d1d5db] px-2 py-1.5 bg-white" />
                    <span className="text-[#6b7280]">to</span>
                    <input type="time" name={`to_${d}`} defaultValue={r ? toTime(r.endMin) : closes} className="rounded-lg border border-[#d1d5db] px-2 py-1.5 bg-white" />
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
        <Card title="Anything your manager should know?">
          <textarea name="note" defaultValue={note} rows={2} placeholder="e.g. exams Dec 10–14, can't do closes" className="w-full rounded-xl border border-[#d1d5db] px-3 py-2.5 text-[15px] bg-white" />
        </Card>
        <button className="w-full rounded-xl bg-[#111827] text-white text-[17px] font-semibold py-4">Save availability</button>
        <p className="text-center text-[13px] text-[#6b7280]">Tick the days you can work and set the hours. Untick a day to say you&apos;re not available.{overnight && <> The store is open {opens}–{closes} — an end time like {closes} means the early hours of the next morning.</>}</p>
      </form>
    </AppShell>
  );
}

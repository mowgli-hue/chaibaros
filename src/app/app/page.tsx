import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { AppShell, Card, Chip } from "@/components/app/shell";
import { AutoRefresh } from "@/components/auto-refresh";
import { StorePicker } from "@/components/app/store-picker";
import { myUpcomingShifts, openClockEntry } from "@/lib/queries";
import { fmtDateTime, fmtTime } from "@/lib/dates";
import { appClockIn, appClockOut } from "@/actions/staff-app";

function elapsed(from: Date) {
  const m = Math.max(0, Math.round((Date.now() - from.getTime()) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

export default async function AppHome() {
  const viewer = await requireViewer();
  const [shifts, open] = await Promise.all([myUpcomingShifts(viewer.id, 3), openClockEntry(viewer.id)]);
  const now = new Date();
  const todayShift = shifts.find((s) => s.startsAt.toDateString() === now.toDateString());
  const next = shifts[0];
  const defaultStore = todayShift?.locationId ?? next?.locationId ?? viewer.locations[0]?.id;
  const since = open ? elapsed(open.clockIn) : "";

  return (
    <AppShell viewer={viewer} active="/app" subtitle={now.toLocaleDateString("en-CA", { weekday: "long", day: "numeric", month: "long" })}>
      <AutoRefresh seconds={60} />

      {open ? (
        <section className="rounded-2xl bg-[#1f6b3a] text-white p-5">
          <div className="text-[13px] uppercase tracking-wide opacity-80">On the clock</div>
          <div className="text-[28px] font-semibold leading-tight mt-1">{open.location.name}</div>
          <div className="text-[15px] opacity-90 mt-1">Since {fmtTime(open.clockIn)} · {since}</div>
          <form action={appClockOut} className="mt-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <label className="text-[15px]" htmlFor="breakMin">Break taken</label>
              <select id="breakMin" name="breakMin" defaultValue="30" className="rounded-lg bg-white/15 border border-white/30 px-3 py-2 text-[15px] text-white [&>option]:text-black">
                <option value="0">None</option><option value="15">15 min</option><option value="30">30 min</option><option value="45">45 min</option><option value="60">60 min</option>
              </select>
            </div>
            <button className="w-full rounded-xl bg-white text-[#1f6b3a] text-[18px] font-semibold py-4">Clock out</button>
          </form>
        </section>
      ) : (
        <form action={appClockIn} className="rounded-2xl border border-[#e9e2d8] bg-white p-5 space-y-4">
          <div>
            <div className="text-[13px] uppercase tracking-wide text-[#8a7a6c]">Where are you working?</div>
            <StorePicker stores={viewer.locations.map((l) => ({ id: l.id, name: l.name, city: l.city }))} defaultId={defaultStore} />
          </div>
          <div className="text-[15px] text-[#6b5b4d]">
            {todayShift ? <>Today&apos;s shift: <b className="text-[#1f1a16]">{fmtTime(todayShift.startsAt)}–{fmtTime(todayShift.endsAt)}</b> at {todayShift.location.name}</> : next ? <>Next shift: <b className="text-[#1f1a16]">{fmtDateTime(next.startsAt)}</b></> : "No shift scheduled today."}
          </div>
          <button className="w-full rounded-xl bg-[#5b3a1e] text-white text-[18px] font-semibold py-4">Clock in</button>
        </form>
      )}

      <Card title="Coming up">
        {shifts.length === 0 ? (
          <p className="text-[15px] text-[#6b5b4d]">No shifts yet. Your manager adds them; check back here.</p>
        ) : (
          <ul className="divide-y divide-[#f0eae2]">
            {shifts.map((s) => (
              <li key={s.id} className="py-2.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-[16px] font-medium">{fmtDateTime(s.startsAt).replace(/,.*$/, "")} · {fmtTime(s.startsAt)}–{fmtTime(s.endsAt)}</div>
                  <div className="text-[13px] text-[#8a7a6c]">{s.location.name}{s.position ? ` · ${s.position}` : ""}</div>
                </div>
                {s.status === "open" && <Chip tone="info">open</Chip>}
              </li>
            ))}
          </ul>
        )}
        <Link href="/app/shifts" className="block mt-3 text-[15px] font-medium text-[#5b3a1e]">All shifts →</Link>
      </Card>

      <Link href="/app/report" className="block rounded-2xl border border-[#e9e2d8] bg-white p-4">
        <div className="text-[16px] font-medium">Something not working?</div>
        <div className="text-[14px] text-[#8a7a6c]">Report a problem — your manager is notified right away.</div>
      </Link>
    </AppShell>
  );
}

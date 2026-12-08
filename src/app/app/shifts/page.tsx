import { requireViewer } from "@/lib/access";
import { AppShell, Card } from "@/components/app/shell";
import { Badge } from "@/components/shell";
import { db } from "@/db";
import { myUpcomingShifts } from "@/lib/queries";
import { fmtDateTime, fmtTime, money, paidHours, weekRange } from "@/lib/dates";
import { addAvailability, claimShift, removeAvailability } from "@/actions/schedule";
import { cancelSwap, offerSwap, takeSwap } from "@/actions/swaps";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const mins = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export default async function ShiftsPage() {
  const viewer = await requireViewer();
  const shifts = await myUpcomingShifts(viewer.id, 30);
  const openShifts = await db.query.shifts.findMany({
    where: (s, { and, eq, gte, inArray }) => and(eq(s.status, "open"), gte(s.startsAt, new Date()), inArray(s.locationId, viewer.locations.map((l) => l.id).concat("-"))),
    with: { location: true, claims: true },
    orderBy: (s, { asc }) => asc(s.startsAt),
    limit: 20,
  });
  const avail = await db.query.availability.findMany({ where: (a, { eq }) => eq(a.userId, viewer.id), orderBy: (a, { asc }) => [asc(a.weekday), asc(a.startMin)] });
  const { start } = weekRange(new Date());
  const since = new Date(start.getTime() - 7 * 86400000);
  const entries = await db.query.timeEntries.findMany({ where: (t, { and, eq, gte }) => and(eq(t.userId, viewer.id), gte(t.clockIn, since)), orderBy: (t, { desc }) => desc(t.clockIn) });
  const hours = entries.reduce((a, e) => a + (e.clockOut ? paidHours(e.clockIn, e.clockOut, e.breakMin) : 0), 0);
  const tips = entries.reduce((a, e) => a + e.declaredTipsCents, 0);
  const swaps = await db.query.shiftSwaps.findMany({
    where: (t, { and, inArray }) => and(inArray(t.status, ["open", "taken"])),
    with: { shift: { with: { location: true } }, fromUser: true, toUser: true },
    orderBy: (t, { desc }) => desc(t.createdAt),
  });
  const mySwaps = swaps.filter((x) => x.fromUserId === viewer.id);
  const teamSwaps = swaps.filter((x) => x.fromUserId !== viewer.id && viewer.locations.some((l) => l.id === x.shift.locationId) && x.shift.startsAt > new Date());
  const byDay = new Map<string, typeof shifts>();
  shifts.forEach((s) => { const k = s.startsAt.toDateString(); byDay.set(k, [...(byDay.get(k) ?? []), s]); });

  return (
    <AppShell viewer={viewer} active="/app/shifts" title="My shifts">
      <Card title="Coming up">
        {shifts.length === 0 ? <p className="text-sm text-[#7a6a5c]">Nothing scheduled yet.</p> : (
          <ul className="divide-y divide-[var(--line)]">
            {[...byDay.entries()].map(([day, list]) => (
              <li key={day} className="py-2">
                <div className="text-xs uppercase tracking-wide text-[#7a6a5c]">{day === new Date().toDateString() ? "Today" : day}</div>
                {list.map((s) => {
                  const offer = mySwaps.find((x) => x.shiftId === s.id);
                  return (
                    <div key={s.id} className="py-0.5">
                      <div className="flex justify-between text-sm"><span className="font-medium">{fmtTime(s.startsAt)} – {fmtTime(s.endsAt)}</span><span className="text-[#7a6a5c]">{s.location.name} · {s.position}</span></div>
                      {offer ? (
                        <div className="flex items-center gap-2 text-xs mt-1"><Badge tone={offer.status === "taken" ? "info" : "warn"}>{offer.status === "taken" ? `${offer.toUser?.name} will cover · awaiting manager` : "offered to team"}</Badge><form action={cancelSwap}><input type="hidden" name="swapId" value={offer.id} /><button className="underline text-[#7a6a5c]">withdraw</button></form></div>
                      ) : s.status === "published" && s.startsAt.getTime() - Date.now() > 2 * 3600000 ? (
                        <details className="text-xs mt-1"><summary className="cursor-pointer text-[#7a6a5c]">Can&apos;t make it? Offer to team</summary><form action={offerSwap} className="flex gap-2 mt-1"><input type="hidden" name="shiftId" value={s.id} /><input name="reason" className="input !py-1" placeholder="reason (optional)" /><button className="btn-secondary btn-sm">Offer</button></form></details>
                      ) : null}
                    </div>
                  );
                })}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {teamSwaps.length > 0 && (
        <Card title="Teammates need cover">
          <ul className="divide-y divide-[var(--line)]">
            {teamSwaps.map((x) => (
              <li key={x.id} className="py-2 flex items-center justify-between gap-2 text-sm">
                <span><b>{fmtDateTime(x.shift.startsAt)}</b> – {fmtTime(x.shift.endsAt)}<div className="text-xs text-[#7a6a5c]">{x.fromUser.name} · {x.shift.location.name} · {x.shift.position}{x.reason ? ` · “${x.reason}”` : ""}</div></span>
                {x.status === "taken" ? <Badge tone="info">{x.toUserId === viewer.id ? "you · pending" : "taken"}</Badge> : <form action={takeSwap}><input type="hidden" name="swapId" value={x.id} /><button className="btn-primary btn-sm">Cover it</button></form>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`Open shifts · pick one up`}>
        {openShifts.length === 0 ? <p className="text-sm text-[#7a6a5c]">None right now. You&apos;ll get a notification when one opens.</p> : (
          <ul className="divide-y divide-[var(--line)]">
            {openShifts.map((s) => {
              const claimed = s.claims.some((c) => c.userId === viewer.id && c.status === "pending");
              return (
                <li key={s.id} className="py-2 flex items-center justify-between gap-2 text-sm">
                  <span><b>{fmtDateTime(s.startsAt)}</b> – {fmtTime(s.endsAt)}<div className="text-xs text-[#7a6a5c]">{s.location.name} · {s.position}{s.claims.length ? ` · ${s.claims.length} asked` : ""}</div></span>
                  {claimed ? <Badge tone="info">requested</Badge> : <form action={claimShift}><input type="hidden" name="shiftId" value={s.id} /><button className="btn-primary btn-sm">I&apos;ll take it</button></form>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="This pay period">
        <div className="flex justify-between text-sm"><span>Hours (last 2 weeks)</span><b>{hours.toFixed(1)} h</b></div>
        <div className="flex justify-between text-sm"><span>Tips declared</span><b>{money(tips)}</b></div>
      </Card>

      <Card title="When I can work">
        <ul className="text-sm space-y-1 mb-3">
          {avail.map((a) => (
            <li key={a.id} className="flex justify-between items-center"><span>{weekdays[a.weekday]} {mins(a.startMin)}–{mins(a.endMin)}</span><form action={removeAvailability}><input type="hidden" name="id" value={a.id} /><button className="btn-secondary btn-sm">✕</button></form></li>
          ))}
          {avail.length === 0 && <li className="text-[#7a6a5c]">Not set — add the days and times you can work so your manager schedules you right.</li>}
        </ul>
        <form action={addAvailability} className="grid grid-cols-3 gap-2 items-end">
          <div><label className="label">Day</label><select name="weekday" className="input">{weekdays.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></div>
          <div><label className="label">From</label><input name="start" type="time" className="input" defaultValue="09:00" /></div>
          <div><label className="label">To</label><input name="end" type="time" className="input" defaultValue="17:00" /></div>
          <div className="col-span-3"><button className="btn-secondary w-full">Add</button></div>
        </form>
      </Card>
    </AppShell>
  );
}

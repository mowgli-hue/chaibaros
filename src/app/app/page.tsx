import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { AppShell, Card } from "@/components/app/shell";
import { AutoRefresh } from "@/components/auto-refresh";
import { Badge } from "@/components/shell";
import { myUpcomingShifts, openClockEntry } from "@/lib/queries";
import { channelsFor } from "@/lib/chat";
import { modulesFor } from "@/lib/training";
import { fmtDateTime, fmtTime } from "@/lib/dates";
import { clockIn, clockOut } from "@/actions/schedule";
import { db } from "@/db";
import { desc, eq, inArray, and, isNull } from "drizzle-orm";
import { chatMessages, chatChannels, users } from "@/db/schema";

export default async function AppHome() {
  const viewer = await requireViewer();
  const [shifts, open, channels, modules] = await Promise.all([myUpcomingShifts(viewer.id, 3), openClockEntry(viewer.id), channelsFor(viewer), modulesFor(viewer)]);
  const unread = channels.reduce((a, c) => a + c.unread, 0);
  const annIds = channels.filter((c) => c.kind === "announcements").map((c) => c.id);
  const latest = annIds.length
    ? (await db.select({ m: chatMessages, author: users.name, channel: chatChannels.name }).from(chatMessages).innerJoin(chatChannels, eq(chatChannels.id, chatMessages.channelId)).leftJoin(users, eq(users.id, chatMessages.authorId)).where(and(inArray(chatMessages.channelId, annIds), isNull(chatMessages.deletedAt))).orderBy(desc(chatMessages.createdAt)).limit(2))
    : [];
  const due = modules.filter((m) => m.required && m.status !== "passed");
  const next = shifts[0];
  const todayShift = shifts.find((s) => s.startsAt.toDateString() === new Date().toDateString());

  return (
    <AppShell viewer={viewer} active="/app" unreadChat={unread}>
      <AutoRefresh seconds={30} />
      <Card className={open ? "!bg-green-50 !border-green-200" : ""}>
        {open ? (
          <form action={clockOut} className="space-y-3">
            <div className="text-sm">On the clock at <b>{open.location.name}</b> since <b>{fmtTime(open.clockIn)}</b></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label">Break (min)</label><input name="breakMin" type="number" inputMode="numeric" className="input" defaultValue={30} /></div>
              <div><label className="label">Cash tips $</label><input name="tips" type="number" step="0.01" inputMode="decimal" className="input" defaultValue={0} /></div>
            </div>
            <button className="btn-danger w-full !py-4 !text-base">Clock out</button>
          </form>
        ) : (
          <form action={clockIn} className="space-y-3">
            <div className="text-sm">{todayShift ? <>Today: <b>{fmtTime(todayShift.startsAt)}–{fmtTime(todayShift.endsAt)}</b> at {todayShift.location.name}</> : next ? <>Next shift: <b>{fmtDateTime(next.startsAt)}</b> at {next.location.name}</> : "No shift scheduled — check open shifts."}</div>
            <div><label className="label">Store</label>
              <select name="locationId" className="input" defaultValue={todayShift?.locationId ?? next?.locationId ?? viewer.locations[0]?.id}>{viewer.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            </div>
            <button className="btn-primary w-full !py-4 !text-base">Clock in</button>
          </form>
        )}
      </Card>

      {latest.length > 0 && (
        <Card title="Announcements">
          <ul className="space-y-2">
            {latest.map(({ m, author, channel }) => (
              <li key={m.id} className="text-sm"><Link href={`/app/chat/${m.channelId}`} className="block"><div className="text-xs text-[#7a6a5c]">{author} · {fmtDateTime(m.createdAt)} · {channel}</div><div className="line-clamp-3">{m.body}</div>{m.requiresAck && <Badge tone="warn">needs your OK</Badge>}</Link></li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Link href="/app/shifts" className="card !p-4"><div className="text-xs uppercase tracking-wide text-[#7a6a5c]">Upcoming shifts</div><div className="text-2xl font-semibold">{shifts.length}</div><div className="text-xs text-[#7a6a5c]">{next ? fmtDateTime(next.startsAt) : "none"}</div></Link>
        <Link href="/app/chat" className="card !p-4"><div className="text-xs uppercase tracking-wide text-[#7a6a5c]">Unread messages</div><div className="text-2xl font-semibold">{unread}</div><div className="text-xs text-[#7a6a5c]">{channels.length} channels</div></Link>
        <Link href="/app/learn" className="card !p-4"><div className="text-xs uppercase tracking-wide text-[#7a6a5c]">Training due</div><div className={`text-2xl font-semibold ${due.length ? "text-amber-700" : ""}`}>{due.length}</div><div className="text-xs text-[#7a6a5c]">{modules.filter((m) => m.status === "passed").length} completed</div></Link>
        <Link href="/app/me" className="card !p-4"><div className="text-xs uppercase tracking-wide text-[#7a6a5c]">My ID</div><div className="text-2xl font-semibold">{viewer.name?.split(" ")[0]}</div><div className="text-xs text-[#7a6a5c]">{viewer.locations.map((l) => l.role.replace("_", " ")).filter((v, i, a) => a.indexOf(v) === i).join(", ")}</div></Link>
      </div>

    </AppShell>
  );
}

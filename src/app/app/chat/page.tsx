import Link from "next/link";
import { eq, inArray } from "drizzle-orm";
import { requireViewer } from "@/lib/access";
import { AppShell, Card } from "@/components/app/shell";
import { AutoRefresh } from "@/components/auto-refresh";
import { channelsFor } from "@/lib/chat";
import { fmtDateTime } from "@/lib/dates";
import { db } from "@/db";
import { memberships, users } from "@/db/schema";
import { startDirect } from "@/actions/chat";

const ICON: Record<string, string> = { announcements: "📣", store: "🏪", managers: "🗝", direct: "💬" };

export default async function ChatList() {
  const viewer = await requireViewer();
  const channels = await channelsFor(viewer);
  const unread = channels.reduce((a, c) => a + c.unread, 0);
  const teammates = viewer.locations.length
    ? await db.selectDistinct({ id: users.id, name: users.name }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(inArray(memberships.locationId, viewer.locations.map((l) => l.id)))
    : [];
  return (
    <AppShell viewer={viewer} active="/app/chat" title="Team chat" unreadChat={unread}>
      <AutoRefresh seconds={15} />
      <ul className="space-y-2">
        {channels.map((c) => (
          <li key={c.id}>
            <Link href={`/app/chat/${c.id}`} className="card !p-3 flex items-center gap-3">
              <span className="text-2xl">{ICON[c.kind]}</span>
              <span className="flex-1 min-w-0">
                <span className="font-semibold block truncate">{c.name}</span>
                <span className="text-xs text-[#7a6a5c]">{c.lastMessageAt ? fmtDateTime(c.lastMessageAt) : "No messages yet"}{c.postMinRole !== "staff" ? " · managers post" : ""}</span>
              </span>
              {c.unread > 0 && <span className="bg-[var(--chai)] text-white rounded-full text-xs px-2 py-0.5">{c.unread}</span>}
            </Link>
          </li>
        ))}
        {channels.length === 0 && <li className="text-sm text-[#7a6a5c]">No channels yet — your manager sets these up.</li>}
      </ul>
      <Card title="Message a teammate">
        <form action={startDirect} className="flex gap-2">
          <select name="userId" className="input">{teammates.filter((t) => t.id !== viewer.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <button className="btn-secondary">Open</button>
        </form>
      </Card>
    </AppShell>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireViewer } from "@/lib/access";
import { AppShell } from "@/components/app/shell";
import { AutoRefresh } from "@/components/auto-refresh";
import { Badge } from "@/components/shell";
import { canPost, canSee, markRead, messagesFor, audienceFor } from "@/lib/chat";
import { fmtDateTime } from "@/lib/dates";
import { acknowledge, deleteMessage, sendMessage, togglePin } from "@/actions/chat";

export default async function ChannelPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireViewer();
  const { id } = await params;
  const channel = await canSee(viewer, id);
  if (!channel) notFound();
  await markRead(viewer.id, id);
  const msgs = await messagesFor(id, 80);
  const isMgr = viewer.isOwner || viewer.isFranchisor || viewer.locations.some((l) => l.role === "manager");
  const audience = channel.kind === "announcements" && isMgr ? (await audienceFor(channel)).length : 0;
  const pinned = msgs.filter((m) => m.pinned);
  const poster = canPost(viewer, channel);

  return (
    <AppShell viewer={viewer} active="/app/chat" title={channel.name} right={<Link href="/app/chat" className="text-sm opacity-80">← Back</Link>}>
      <AutoRefresh seconds={8} />
      {pinned.length > 0 && (
        <div className="card !p-3 !bg-amber-50 !border-amber-200 text-sm">
          <div className="text-xs uppercase tracking-wide text-amber-800 mb-1">Pinned</div>
          {pinned.map((m) => <div key={m.id} className="mb-1">{m.body}</div>)}
        </div>
      )}
      <ul className="space-y-3">
        {msgs.map((m) => {
          const mine = m.authorId === viewer.id;
          const acked = m.ackedBy.includes(viewer.id);
          return (
            <li key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${mine ? "bg-[var(--chai)] text-white" : "bg-white border border-[var(--line)]"}`}>
                {!mine && <div className="text-[11px] font-semibold opacity-80">{m.author}</div>}
                <div className="whitespace-pre-wrap break-words">{m.body}</div>
                {m.attachments.map((a, i) => a.type === "image" ? // eslint-disable-next-line @next/next/no-img-element
                <img key={i} src={a.url} alt={a.name} className="mt-2 rounded-lg max-h-64" /> : <a key={i} href={a.url} target="_blank" className="block mt-1 underline text-xs">{a.name}</a>)}
                <div className={`text-[10px] mt-1 ${mine ? "opacity-70" : "text-[#7a6a5c]"}`}>{fmtDateTime(m.createdAt)}{m.pinned ? " · pinned" : ""}</div>
                {m.requiresAck && (
                  <div className="mt-2 flex items-center gap-2">
                    {acked ? <Badge tone="good">You acknowledged</Badge> : <form action={acknowledge}><input type="hidden" name="messageId" value={m.id} /><button className="btn-secondary btn-sm">Got it ✓</button></form>}
                    {isMgr && <span className="text-[10px] opacity-80">{m.ackedBy.length}{audience ? `/${audience}` : ""} acknowledged</span>}
                  </div>
                )}
                {(isMgr || mine) && (
                  <div className="mt-1 flex gap-2 text-[10px] opacity-70">
                    {isMgr && <form action={togglePin}><input type="hidden" name="messageId" value={m.id} /><button>{m.pinned ? "unpin" : "pin"}</button></form>}
                    <form action={deleteMessage}><input type="hidden" name="messageId" value={m.id} /><button>delete</button></form>
                  </div>
                )}
              </div>
            </li>
          );
        })}
        {msgs.length === 0 && <li className="text-sm text-[#7a6a5c] text-center py-8">No messages yet.</li>}
      </ul>
      <div className="fixed bottom-[calc(56px+env(safe-area-inset-bottom))] inset-x-0 max-w-lg mx-auto bg-white border-t border-[var(--line)] p-2">
        {poster ? (
          <form action={sendMessage} className="space-y-1">
            <input type="hidden" name="channelId" value={id} />
            <div className="flex gap-2">
              <textarea name="body" rows={1} className="input flex-1 !py-2" placeholder="Message…" required />
              <button className="btn-primary">Send</button>
            </div>
            <div className="flex gap-3 text-[11px] text-[#7a6a5c] items-center">
              <input name="link" className="input !py-1 !text-xs flex-1" placeholder="Photo/link URL (optional)" />
              {isMgr && <label className="flex items-center gap-1"><input type="checkbox" name="requiresAck" />Needs OK</label>}
              {isMgr && <label className="flex items-center gap-1"><input type="checkbox" name="pinned" />Pin</label>}
            </div>
          </form>
        ) : (
          <p className="text-xs text-[#7a6a5c] text-center py-2">Only managers post here. Tap “Got it” on anything that needs your OK.</p>
        )}
      </div>
    </AppShell>
  );
}

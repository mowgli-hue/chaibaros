import { z } from "zod";
import { json } from "@/lib/api-auth";
import { authenticateStaff } from "@/lib/staff-auth";
import { ackMessage, canSee, markRead, messagesFor, postMessage } from "@/lib/chat";
export const dynamic = "force-dynamic";

/** GET /api/v1/staff/chat/:id?before=ISO&limit= → messages (oldest → newest); marks read. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const a = await authenticateStaff(req, "");
  if (a instanceof Response) return a;
  const { id } = await ctx.params;
  if (!(await canSee(a.viewer, id))) return json({ error: "not found" }, 404);
  const url = new URL(req.url);
  const before = url.searchParams.get("before");
  const msgs = await messagesFor(id, Number(url.searchParams.get("limit") ?? 50), before ? new Date(before) : undefined);
  await markRead(a.viewer.id, id);
  return json({ messages: msgs.map((m) => ({ id: m.id, author_id: m.authorId, author: m.author, body: m.body, attachments: m.attachments, pinned: m.pinned, requires_ack: m.requiresAck, acked_by_me: m.ackedBy.includes(a.viewer.id), ack_count: m.ackedBy.length, created_at: m.createdAt })) });
}

/** POST /api/v1/staff/chat/:id {body, attachments?, requires_ack?} | {ack_message_id} */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const raw = await req.text();
  const a = await authenticateStaff(req, raw);
  if (a instanceof Response) return a;
  const { id } = await ctx.params;
  const p = z.object({ body: z.string().optional(), attachments: z.array(z.object({ url: z.string().url(), name: z.string(), type: z.string() })).optional(), requires_ack: z.boolean().optional(), pinned: z.boolean().optional(), ack_message_id: z.string().optional() }).safeParse(JSON.parse(raw || "{}"));
  if (!p.success) return json({ error: "validation", issues: p.error.issues }, 422);
  if (p.data.ack_message_id) { if (!(await canSee(a.viewer, id))) return json({ error: "not found" }, 404); await ackMessage(a.viewer.id, p.data.ack_message_id); return json({ ok: true }); }
  try {
    const m = await postMessage(a.viewer, id, p.data.body ?? "", { requiresAck: p.data.requires_ack, pinned: p.data.pinned, attachments: p.data.attachments });
    return json({ id: m.id, created_at: m.createdAt }, 201);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "failed" }, 403);
  }
}

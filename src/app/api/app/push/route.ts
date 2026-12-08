import { auth } from "@/auth";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";

export const dynamic = "force-dynamic";

/** Save the browser's push subscription for the signed-in person. */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return new Response("unauthorized", { status: 401 });
  const sub = (await req.json()) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!sub.endpoint) return new Response("bad subscription", { status: 400 });
  await db
    .insert(pushSubscriptions)
    .values({ userId: session.user.id, kind: "webpush", endpoint: sub.endpoint, keys: sub.keys ?? {}, userAgent: req.headers.get("user-agent") })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: session.user.id, keys: sub.keys ?? {}, lastUsedAt: new Date() } });
  return Response.json({ ok: true });
}

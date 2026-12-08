import * as webpush from "web-push";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";

const pub = process.env.VAPID_PUBLIC_KEY;
const priv = process.env.VAPID_PRIVATE_KEY;
if (pub && priv) webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:ops@thechaibar.ca", pub, priv);

export const pushEnabled = Boolean(pub && priv);

export async function sendPushToUsers(userIds: string[], payload: { title: string; body: string; url?: string; tag?: string }) {
  if (!pushEnabled || !userIds.length) return 0;
  const subs = await db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.userId, userIds));
  let sent = 0;
  await Promise.allSettled(
    subs.map(async (s) => {
      if (s.kind !== "webpush") return;
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh ?? "", auth: s.keys.auth ?? "" } }, JSON.stringify(payload), { TTL: 3600 });
        sent++;
        await db.update(pushSubscriptions).set({ lastUsedAt: new Date() }).where(eq(pushSubscriptions.id, s.id));
      } catch (e: unknown) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
      }
    }),
  );
  return sent;
}

import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { webhookInbox } from "@/db/schema";
import { processUberEvents } from "@/lib/uber";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/uber — primary webhook URL for the Uber Eats Marketplace app.
 * Uber signs each body with HMAC-SHA256 using the webhook Signing Key set in the Uber developer dashboard (header X-Uber-Signature).
 * Until UBER_WEBHOOK_SECRET is set in Railway we store events unverified, flagged as such, and never act on them.
 * Events handled downstream: orders.notification, orders.cancel, store.provisioned / deprovisioned, eats.report.success.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get("x-uber-signature") ?? "";
  // Uber signs with the webhook Signing Key (dashboard) or, on older setups, the app's client secret: accept either.
  const secrets = [process.env.UBER_WEBHOOK_SECRET, process.env.UBER_CLIENT_SECRET].filter((x): x is string => Boolean(x));
  let verified = false;
  if (secrets.length) {
    verified = secrets.some((secret) => {
      const expected = createHmac("sha256", secret).update(raw).digest("hex");
      return sig.length === expected.length && timingSafeEqual(Buffer.from(sig.toLowerCase()), Buffer.from(expected));
    });
    if (!verified) return new Response("bad signature", { status: 401 });
  }
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  await db.insert(webhookInbox).values({
    provider: "uber_eats",
    eventType: String(body.event_type ?? body.eventType ?? "unknown"),
    externalId: typeof body.event_id === "string" ? body.event_id : null,
    payload: body,
    verified,
  }).onConflictDoNothing();
  // Uber expects a fast 200; process in the background right away (the cron worker retries anything left).
  void processUberEvents(10).catch(() => undefined);
  return new Response(null, { status: 200 });
}

export async function GET() {
  return new Response("ok", { status: 200 });
}

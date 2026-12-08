import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { customers, messages, brands } from "@/db/schema";
import { isStop, unsubscribe } from "@/lib/messaging";
import { normalizePhone } from "@/lib/orders";

export const dynamic = "force-dynamic";

/** Twilio inbound SMS webhook (form-encoded). Set the webhook URL to https://<host>/api/webhooks/twilio?brand=<brandId>. */
export async function POST(req: Request) {
  const raw = await req.text();
  const params = Object.fromEntries(new URLSearchParams(raw));
  // Validate X-Twilio-Signature when the auth token is configured.
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (token) {
    const url = process.env.TWILIO_WEBHOOK_URL ?? req.url;
    const sorted = Object.keys(params).sort().map((k) => k + params[k]).join("");
    const expected = createHmac("sha1", token).update(url + sorted).digest("base64");
    if (req.headers.get("x-twilio-signature") !== expected) return new Response("bad signature", { status: 403 });
  }
  const brandId = new URL(req.url).searchParams.get("brand") ?? (await db.select({ id: brands.id }).from(brands).limit(1))[0]?.id;
  if (!brandId) return twiml("");
  const from = normalizePhone(params.From ?? "");
  const body = String(params.Body ?? "");
  if (isStop(body)) { await unsubscribe(brandId, from, "sms"); return twiml("You're unsubscribed from The Chai Bar messages. Reply START to rejoin."); }
  if (/^\s*start\s*$/i.test(body)) { await db.update(customers).set({ marketingConsent: true, unsubscribedAt: null, consentSource: "sms_start", consentAt: new Date() }).where(and(eq(customers.brandId, brandId), eq(customers.phone, from))); return twiml("Welcome back to The Chai Bar messages."); }
  const [c] = await db.select().from(customers).where(and(eq(customers.brandId, brandId), eq(customers.phone, from)));
  await db.insert(messages).values({ brandId, customerId: c?.id ?? null, channel: "sms", direction: "in", to: from, body, status: "received", providerId: params.MessageSid ?? null });
  return twiml("");
}

function twiml(msg: string) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${msg ? `<Message>${msg}</Message>` : ""}</Response>`, { headers: { "content-type": "text/xml" } });
}

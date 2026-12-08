import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { brands, customers, messages } from "@/db/schema";
import { isStop, unsubscribe } from "@/lib/messaging";
import { normalizePhone } from "@/lib/orders";

export const dynamic = "force-dynamic";

/** Meta verification handshake. */
export async function GET(req: Request) {
  const u = new URL(req.url);
  if (u.searchParams.get("hub.mode") === "subscribe" && u.searchParams.get("hub.verify_token") === process.env.WHATSAPP_VERIFY_TOKEN) return new Response(u.searchParams.get("hub.challenge") ?? "", { status: 200 });
  return new Response("forbidden", { status: 403 });
}

/** Inbound messages + delivery statuses from the WhatsApp Cloud API. */
export async function POST(req: Request) {
  const raw = await req.text();
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (secret) {
    const sig = req.headers.get("x-hub-signature-256") ?? "";
    const expected = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return new Response("bad signature", { status: 403 });
  }
  const brandId = new URL(req.url).searchParams.get("brand") ?? (await db.select({ id: brands.id }).from(brands).limit(1))[0]?.id;
  if (!brandId) return Response.json({ ok: true });
  const body = JSON.parse(raw || "{}") as { entry?: Array<{ changes?: Array<{ value?: { messages?: Array<{ from: string; id: string; text?: { body: string }; type: string }>; statuses?: Array<{ id: string; status: string }> } }> }> };
  for (const entry of body.entry ?? []) for (const ch of entry.changes ?? []) {
    for (const m of ch.value?.messages ?? []) {
      const from = normalizePhone(m.from);
      const text = m.text?.body ?? `[${m.type}]`;
      if (isStop(text)) { await unsubscribe(brandId, from, "whatsapp"); continue; }
      const [c] = await db.select().from(customers).where(and(eq(customers.brandId, brandId), eq(customers.phone, from)));
      await db.insert(messages).values({ brandId, customerId: c?.id ?? null, channel: "whatsapp", direction: "in", to: from, body: text, status: "received", providerId: m.id });
    }
    for (const s of ch.value?.statuses ?? []) {
      if (s.status === "delivered" || s.status === "read") await db.update(messages).set({ status: "delivered" }).where(eq(messages.providerId, s.id));
      if (s.status === "failed") await db.update(messages).set({ status: "failed", error: "provider failed" }).where(eq(messages.providerId, s.id));
    }
  }
  return Response.json({ ok: true });
}

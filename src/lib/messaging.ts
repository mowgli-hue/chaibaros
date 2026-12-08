/**
 * Outbound messaging with three providers and a console fallback for dev.
 *  - WhatsApp: Meta Cloud API (marketing messages must use an approved template; free-form text only inside a 24h customer-service window)
 *  - SMS: Twilio
 *  - Email: Resend
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, customers, messages, automations } from "@/db/schema";
import { sendMail, layout } from "./mail";

const WA_TOKEN = process.env.WHATSAPP_TOKEN;
const WA_PHONE_ID = process.env.WHATSAPP_PHONE_ID; // marketing number
const TW_SID = process.env.TWILIO_ACCOUNT_SID;
const TW_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TW_FROM = process.env.TWILIO_FROM;
const BRAND_FOOTER = process.env.MARKETING_FOOTER ?? "The Chai Bar · Reply STOP to opt out";

export const providers = { whatsapp: Boolean(WA_TOKEN && WA_PHONE_ID), sms: Boolean(TW_SID && TW_TOKEN && TW_FROM), email: Boolean(process.env.RESEND_API_KEY) };

export function render(body: string, vars: Record<string, string | undefined>) {
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => vars[k] ?? "");
}

type SendInput = { brandId: string; customerId: string | null; to: string; channel: "whatsapp" | "sms" | "email"; body: string; templateName?: string | null; templateParams?: string[]; campaignId?: string | null; automationId?: string | null; subject?: string };

/** Sends one message and records it. Never throws; failures are stored on the row. */
export async function sendMessage(input: SendInput) {
  const [row] = await db.insert(messages).values({ brandId: input.brandId, customerId: input.customerId, campaignId: input.campaignId ?? null, automationId: input.automationId ?? null, channel: input.channel, direction: "out", to: input.to, body: input.body, status: "queued" }).returning();
  let providerId: string | null = null;
  let error: string | null = null;
  let cost = 0;
  try {
    if (input.channel === "whatsapp") {
      if (!providers.whatsapp) { console.log(`[whatsapp:dev] to=${input.to} ${input.templateName ? `template=${input.templateName}` : ""}\n${input.body}`); providerId = "dev"; }
      else {
        const payload = input.templateName
          ? { messaging_product: "whatsapp", to: input.to.replace("+", ""), type: "template", template: { name: input.templateName, language: { code: "en" }, components: input.templateParams?.length ? [{ type: "body", parameters: input.templateParams.map((t) => ({ type: "text", text: t })) }] : [] } }
          : { messaging_product: "whatsapp", to: input.to.replace("+", ""), type: "text", text: { body: input.body } };
        const res = await fetch(`https://graph.facebook.com/v20.0/${WA_PHONE_ID}/messages`, { method: "POST", headers: { authorization: `Bearer ${WA_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
        const j = (await res.json()) as { messages?: { id: string }[]; error?: { message: string } };
        if (!res.ok) throw new Error(j.error?.message ?? `WhatsApp ${res.status}`);
        providerId = j.messages?.[0]?.id ?? null;
        cost = 2; // approx CAD cents per marketing conversation; refine from Meta billing
      }
    } else if (input.channel === "sms") {
      const text = `${input.body}\n${BRAND_FOOTER}`;
      if (!providers.sms) { console.log(`[sms:dev] to=${input.to}\n${text}`); providerId = "dev"; }
      else {
        const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TW_SID}/Messages.json`, { method: "POST", headers: { authorization: "Basic " + Buffer.from(`${TW_SID}:${TW_TOKEN}`).toString("base64"), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ To: input.to, From: TW_FROM!, Body: text }), signal: AbortSignal.timeout(15000) });
        const j = (await res.json()) as { sid?: string; message?: string };
        if (!res.ok) throw new Error(j.message ?? `Twilio ${res.status}`);
        providerId = j.sid ?? null;
        cost = 1;
      }
    } else {
      await sendMail({ to: input.to, subject: input.subject ?? "A note from The Chai Bar", text: input.body, html: layout(input.subject ?? "From The Chai Bar", `<p>${input.body.replace(/\n/g, "<br>")}</p><p style="font-size:11px;color:#888">${BRAND_FOOTER}</p>`) });
      providerId = "resend";
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await db.update(messages).set({ status: error ? "failed" : "sent", providerId, error, costCents: cost }).where(eq(messages.id, row.id));
  if (input.campaignId) await db.update(campaigns).set(error ? { failedCount: sql`${campaigns.failedCount} + 1` } : { sentCount: sql`${campaigns.sentCount} + 1`, costCents: sql`${campaigns.costCents} + ${cost}` }).where(eq(campaigns.id, input.campaignId));
  if (input.automationId && !error) await db.update(automations).set({ sentCount: sql`${automations.sentCount} + 1` }).where(eq(automations.id, input.automationId));
  return { id: row.id, ok: !error, error };
}

/** Choose the channel + address for a customer. */
export function routeFor(c: typeof customers.$inferSelect, preferred: "whatsapp" | "sms" | "email") {
  if (preferred === "email") return c.email ? { channel: "email" as const, to: c.email } : c.phone ? { channel: (providers.whatsapp ? "whatsapp" : "sms") as "whatsapp" | "sms", to: c.phone } : null;
  if (c.phone) return { channel: preferred === "whatsapp" && !providers.whatsapp && providers.sms ? ("sms" as const) : preferred, to: c.phone };
  return c.email ? { channel: "email" as const, to: c.email } : null;
}

/** STOP / UNSUBSCRIBE handling — instant, across channels. */
export async function unsubscribe(brandId: string, phoneOrEmail: string, source: string) {
  const isEmail = phoneOrEmail.includes("@");
  const rows = await db.update(customers).set({ marketingConsent: false, unsubscribedAt: new Date() }).where(isEmail ? sql`${customers.brandId} = ${brandId} and ${customers.email} = ${phoneOrEmail.toLowerCase()}` : sql`${customers.brandId} = ${brandId} and ${customers.phone} = ${phoneOrEmail}`).returning({ id: customers.id });
  for (const r of rows) await db.insert(messages).values({ brandId, customerId: r.id, channel: isEmail ? "email" : "sms", direction: "in", to: phoneOrEmail, body: `STOP (${source})`, status: "received", handledAt: new Date() });
  return rows.length;
}

export function isStop(text: string) {
  return /^\s*(stop|unsubscribe|cancel|end|quit|arrêt|बंद|ਬੰਦ)\s*$/i.test(text);
}

"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, automations, campaigns, customers, messages, segments, type SegmentRules } from "@/db/schema";
import { requireViewer } from "@/lib/access";
import { runCampaign } from "@/lib/campaigns";
import { countSegment } from "@/lib/segments";
import { render, routeFor, sendMessage } from "@/lib/messaging";

function assertMarketer(viewer: Awaited<ReturnType<typeof requireViewer>>, brandId: string) {
  if (viewer.brandIds.includes(brandId)) return;
  if (viewer.isOwner && viewer.locations.some((l) => l.brandId === brandId)) return;
  throw new Error("Owner or franchisor required");
}

export async function upsertSegment(formData: FormData) {
  const viewer = await requireViewer();
  const brandId = String(formData.get("brandId"));
  assertMarketer(viewer, brandId);
  const id = String(formData.get("id") ?? "");
  const name = z.string().min(1).parse(formData.get("name"));
  const num = (k: string) => (formData.get(k) ? Number(formData.get(k)) : undefined);
  const rules: SegmentRules = {
    minVisits: num("minVisits"), maxVisits: num("maxVisits"), lastSeenWithinDays: num("lastSeenWithinDays"), lastSeenOlderThanDays: num("lastSeenOlderThanDays"), minLifetimeCents: formData.get("minLifetime") ? Math.round(Number(formData.get("minLifetime")) * 100) : undefined,
    channelsUsed: formData.getAll("channelsUsed").map(String), channelsNotUsed: formData.getAll("channelsNotUsed").map(String), locationIds: formData.getAll("locationIds").map(String), tier: formData.getAll("tier").map(String),
  };
  (Object.keys(rules) as (keyof SegmentRules)[]).forEach((k) => { const v = rules[k]; if (v === undefined || (Array.isArray(v) && v.length === 0)) delete rules[k]; });
  const lastCount = await countSegment(brandId, rules);
  if (id) await db.update(segments).set({ name, rules, lastCount, lastCountedAt: new Date(), description: String(formData.get("description") ?? "") || null }).where(eq(segments.id, id));
  else await db.insert(segments).values({ brandId, name, rules, lastCount, lastCountedAt: new Date(), description: String(formData.get("description") ?? "") || null });
  revalidatePath("/marketing");
}

export async function upsertCampaign(formData: FormData) {
  const viewer = await requireViewer();
  const brandId = String(formData.get("brandId"));
  assertMarketer(viewer, brandId);
  const id = String(formData.get("id") ?? "");
  const d = z.object({ name: z.string().min(1), channel: z.enum(["whatsapp", "sms", "email"]), segmentId: z.string().optional(), body: z.string().min(1), templateName: z.string().optional(), promoCode: z.string().optional(), scheduledAt: z.string().optional() }).parse(Object.fromEntries(formData));
  const values = { name: d.name, channel: d.channel, segmentId: d.segmentId || null, body: d.body, templateName: d.templateName || null, promoCode: d.promoCode?.toUpperCase() || null, scheduledAt: d.scheduledAt ? new Date(d.scheduledAt) : null, status: d.scheduledAt ? "scheduled" : "draft" };
  if (id) await db.update(campaigns).set(values).where(eq(campaigns.id, id));
  else await db.insert(campaigns).values({ brandId, ...values, createdBy: viewer.id });
  revalidatePath("/marketing");
}

export async function sendTest(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("id"));
  const to = String(formData.get("to"));
  const c = await db.query.campaigns.findFirst({ where: (t, { eq }) => eq(t.id, id) });
  if (!c) return;
  assertMarketer(viewer, c.brandId);
  const channel = to.includes("@") ? "email" : c.channel === "email" ? "sms" : c.channel;
  await sendMessage({ brandId: c.brandId, customerId: null, to, channel, body: `[TEST] ${render(c.body, { name: viewer.name?.split(" ")[0] ?? "there", code: c.promoCode ?? "" })}`, templateName: channel === "whatsapp" ? c.templateName : null, templateParams: [viewer.name ?? "there", c.promoCode ?? ""] });
  revalidatePath("/marketing");
}

export async function sendCampaignNow(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("id"));
  const c = await db.query.campaigns.findFirst({ where: (t, { eq }) => eq(t.id, id) });
  if (!c) return;
  assertMarketer(viewer, c.brandId);
  await db.insert(auditLog).values({ actorId: viewer.id, entity: "campaign", entityId: id, action: "send" });
  await runCampaign(id);
  revalidatePath("/marketing");
}

export async function cancelCampaign(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("id"));
  const c = await db.query.campaigns.findFirst({ where: (t, { eq }) => eq(t.id, id) });
  if (!c) return;
  assertMarketer(viewer, c.brandId);
  await db.update(campaigns).set({ status: "cancelled" }).where(eq(campaigns.id, id));
  revalidatePath("/marketing");
}

export async function upsertAutomation(formData: FormData) {
  const viewer = await requireViewer();
  const brandId = String(formData.get("brandId"));
  assertMarketer(viewer, brandId);
  const id = String(formData.get("id") ?? "");
  const d = z.object({ name: z.string().min(1), trigger: z.string(), channel: z.enum(["whatsapp", "sms", "email"]), body: z.string().min(1), templateName: z.string().optional(), promoCode: z.string().optional(), cooldownDays: z.coerce.number().int().min(1), paramN: z.string().optional(), active: z.boolean() }).parse({ ...Object.fromEntries(formData), active: formData.get("active") === "on" });
  const params: Record<string, number> = {};
  if (d.paramN) { const n = Number(d.paramN); if (d.trigger === "nth_visit") params.n = n; else if (d.trigger === "slipping" || d.trigger === "lapsed") params.days = n; else if (d.trigger === "post_visit_review") params.everyNth = n; else if (d.trigger === "app_never_tried") params.minVisits = n; }
  const values = { name: d.name, trigger: d.trigger, channel: d.channel, body: d.body, templateName: d.templateName || null, promoCode: d.promoCode?.toUpperCase() || null, cooldownDays: d.cooldownDays, params, active: d.active };
  if (id) await db.update(automations).set(values).where(eq(automations.id, id));
  else await db.insert(automations).values({ brandId, ...values });
  revalidatePath("/marketing");
}

export async function toggleAutomation(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("id"));
  const a = await db.query.automations.findFirst({ where: (t, { eq }) => eq(t.id, id) });
  if (!a) return;
  assertMarketer(viewer, a.brandId);
  await db.update(automations).set({ active: !a.active }).where(eq(automations.id, id));
  revalidatePath("/marketing");
}

/** Reply from the inbox (customer-service window: free text on WhatsApp within 24h of their message). */
export async function replyInbox(formData: FormData) {
  const viewer = await requireViewer();
  const messageId = String(formData.get("messageId"));
  const body = String(formData.get("body") ?? "").trim();
  const m = await db.query.messages.findFirst({ where: (t, { eq }) => eq(t.id, messageId) });
  if (!m) return;
  const managerOk = viewer.brandIds.includes(m.brandId) || viewer.locations.some((l) => l.brandId === m.brandId && ["manager", "owner"].includes(l.role)) || viewer.isOwner;
  if (!managerOk) throw new Error("Manager required");
  if (body) await sendMessage({ brandId: m.brandId, customerId: m.customerId, to: m.to, channel: m.channel, body });
  await db.update(messages).set({ handledBy: viewer.id, handledAt: new Date(), status: body ? "replied" : "received" }).where(eq(messages.id, messageId));
  revalidatePath("/marketing");
}

export async function setConsent(formData: FormData) {
  const viewer = await requireViewer();
  const customerId = String(formData.get("customerId"));
  const c = await db.query.customers.findFirst({ where: (t, { eq }) => eq(t.id, customerId) });
  if (!c) return;
  assertMarketer(viewer, c.brandId);
  const consent = formData.get("consent") === "on";
  await db.update(customers).set({ marketingConsent: consent, consentSource: consent ? "manual" : c.consentSource, consentAt: consent ? new Date() : c.consentAt, unsubscribedAt: consent ? null : new Date() }).where(eq(customers.id, customerId));
  await db.insert(auditLog).values({ actorId: viewer.id, entity: "customer_consent", entityId: customerId, action: consent ? "grant" : "revoke" });
  revalidatePath("/customers");
  void routeFor;
}

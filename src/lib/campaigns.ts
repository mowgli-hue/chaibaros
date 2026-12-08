import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { automations, campaigns, customers, loyaltyAccounts, messages, orders, promotions, segments } from "@/db/schema";
import { evaluateSegment } from "./segments";
import { render, routeFor, sendMessage } from "./messaging";

function inQuietHours(quietStart: number, quietEnd: number, tz = "America/Vancouver") {
  const h = Number(new Date().toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: tz }));
  return quietStart > quietEnd ? h >= quietStart || h < quietEnd : h >= quietStart && h < quietEnd;
}

/** Send a campaign now (called from the admin action or the cron for scheduled ones). Throttled by `batch`. */
export async function runCampaign(campaignId: string, batch = 200) {
  const [c] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c || !["draft", "scheduled", "sending"].includes(c.status)) return { sent: 0 };
  const seg = c.segmentId ? (await db.select().from(segments).where(eq(segments.id, c.segmentId)))[0] : null;
  const audience = await evaluateSegment(c.brandId, seg?.rules ?? {}, { forSending: true });
  const already = new Set((await db.select({ id: messages.customerId }).from(messages).where(eq(messages.campaignId, campaignId))).map((r) => r.id));
  const pending = audience.filter((a) => !already.has(a.id));
  await db.update(campaigns).set({ status: "sending", audienceCount: audience.length }).where(eq(campaigns.id, campaignId));
  let sent = 0;
  for (const cust of pending.slice(0, batch)) {
    const route = routeFor(cust, c.channel);
    if (!route) continue;
    const body = render(c.body, { name: cust.name?.split(" ")[0] ?? "there", code: c.promoCode ?? "", store: "" });
    await sendMessage({ brandId: c.brandId, customerId: cust.id, to: route.to, channel: route.channel, body, templateName: route.channel === "whatsapp" ? c.templateName : null, templateParams: [cust.name?.split(" ")[0] ?? "there", c.promoCode ?? ""], campaignId: c.id });
    sent++;
  }
  if (pending.length <= batch) await db.update(campaigns).set({ status: "sent", sentAt: new Date() }).where(eq(campaigns.id, campaignId));
  return { sent, remaining: Math.max(0, pending.length - batch) };
}

/** Attribution: orders within 7 days of a message to that customer (or using the campaign's promo code). */
export async function attributeCampaigns(brandId: string) {
  const list = await db.select().from(campaigns).where(and(eq(campaigns.brandId, brandId), inArray(campaigns.status, ["sent", "sending"])));
  for (const c of list) {
    const msgs = await db.select({ customerId: messages.customerId, at: messages.createdAt }).from(messages).where(and(eq(messages.campaignId, c.id), eq(messages.status, "sent")));
    if (!msgs.length) continue;
    const since = msgs.reduce((a, m) => (m.at < a ? m.at : a), new Date());
    const custIds = msgs.map((m) => m.customerId).filter((x): x is string => Boolean(x));
    const rows = custIds.length
      ? await db.select({ customerId: orders.customerId, placedAt: orders.placedAt, net: sql<number>`${orders.subtotalCents} - ${orders.discountCents}` }).from(orders).where(and(eq(orders.brandId, brandId), inArray(orders.customerId, custIds), gte(orders.placedAt, since), sql`${orders.status} in ('completed','ready','preparing','accepted')`))
      : [];
    const byCust = new Map(msgs.map((m) => [m.customerId, m.at]));
    const attributed = rows.filter((r) => { const at = byCust.get(r.customerId!); return at && r.placedAt >= at && r.placedAt.getTime() - at.getTime() <= 7 * 86400000; });
    const replied = await db.select({ n: sql<number>`count(distinct ${messages.customerId})` }).from(messages).where(and(eq(messages.brandId, brandId), eq(messages.direction, "in"), inArray(messages.customerId, custIds.length ? custIds : ["-"]), gte(messages.createdAt, since)));
    await db.update(campaigns).set({ attributedOrders: attributed.length, attributedCents: attributed.reduce((a, r) => a + Number(r.net), 0), repliedCount: Number(replied[0]?.n ?? 0) }).where(eq(campaigns.id, c.id));
  }
}

/** Run every active automation once. Called by the cron (every 5 min); idempotent via cooldown + per-trigger checks. */
export async function runAutomations(brandId: string) {
  const list = await db.select().from(automations).where(and(eq(automations.brandId, brandId), eq(automations.active, true)));
  let sent = 0;
  for (const a of list) {
    if (inQuietHours(a.quietStart, a.quietEnd)) continue;
    const candidates = await candidatesFor(a);
    for (const cust of candidates) {
      // cooldown: skip if we sent this automation to them within cooldownDays
      const [recent] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.automationId, a.id), eq(messages.customerId, cust.id), gte(messages.createdAt, new Date(Date.now() - a.cooldownDays * 86400000)))).limit(1);
      if (recent) continue;
      const route = routeFor(cust, a.channel);
      if (!route) continue;
      const body = render(a.body, { name: cust.name?.split(" ")[0] ?? "there", code: a.promoCode ?? "" });
      await sendMessage({ brandId, customerId: cust.id, to: route.to, channel: route.channel, body, templateName: route.channel === "whatsapp" ? a.templateName : null, templateParams: [cust.name?.split(" ")[0] ?? "there", a.promoCode ?? ""], automationId: a.id });
      sent++;
      if (sent >= 100) return { sent }; // per-run cap
    }
  }
  return { sent };
}

async function candidatesFor(a: typeof automations.$inferSelect) {
  const base = { consentRequired: true };
  const day = Date.now();
  switch (a.trigger) {
    case "first_order": // first order in the last 2 hours
      return (await evaluateSegment(a.brandId, { ...base, maxVisits: 1, minVisits: 1, lastSeenWithinDays: 1 }, { forSending: true })).filter((c) => day - c.firstSeenAt.getTime() <= 2 * 3600000);
    case "nth_visit": {
      const n = Number(a.params.n ?? 5);
      return (await evaluateSegment(a.brandId, { ...base, minVisits: n, maxVisits: n, lastSeenWithinDays: 1 }, { forSending: true }));
    }
    case "slipping": {
      const d = Number(a.params.days ?? 21);
      return evaluateSegment(a.brandId, { ...base, minVisits: 2, lastSeenOlderThanDays: d, lastSeenWithinDays: d + 1 }, { forSending: true });
    }
    case "lapsed": {
      const d = Number(a.params.days ?? 45);
      return evaluateSegment(a.brandId, { ...base, minVisits: 1, lastSeenOlderThanDays: d, lastSeenWithinDays: d + 1 }, { forSending: true });
    }
    case "app_never_tried":
      return (await evaluateSegment(a.brandId, { ...base, minVisits: Number(a.params.minVisits ?? 3), channelsNotUsed: ["app_thru"], lastSeenWithinDays: 1 }, { forSending: true }));
    case "birthday": {
      const mmdd = new Date().toLocaleDateString("en-CA", { month: "2-digit", day: "2-digit", timeZone: "America/Vancouver" }).replace("/", "-");
      return db.select().from(customers).where(and(eq(customers.brandId, a.brandId), eq(customers.marketingConsent, true), sql`${customers.unsubscribedAt} is null`, sql`coalesce(${customers.birthday}, (select birthday from ${loyaltyAccounts} la where la.customer_id = ${customers.id})) = ${mmdd}`));
    }
    case "post_visit_review": {
      const every = Number(a.params.everyNth ?? 4);
      return (await evaluateSegment(a.brandId, { ...base, minVisits: every, lastSeenWithinDays: 1 }, { forSending: true })).filter((c) => c.visits % every === 0 && day - c.lastSeenAt.getTime() > 3600000);
    }
    default:
      return [];
  }
}

export const DEFAULT_AUTOMATIONS: Array<Omit<typeof automations.$inferInsert, "brandId">> = [
  { name: "Welcome after first order", trigger: "first_order", params: {}, channel: "whatsapp", body: "Hi {{name}}, thanks for your first chai with us! You're in the Chai Club now — points on every order, and your next one's easier on the App Thru app. ☕", cooldownDays: 3650, active: true },
  { name: "5th visit — free chai", trigger: "nth_visit", params: { n: 5 }, channel: "whatsapp", body: "{{name}}, that's five visits! Your next chai is on us — show this at the counter or use code {{code}} in App Thru.", promoCode: "FIVE", cooldownDays: 3650, active: false },
  { name: "Slipping — we miss you", trigger: "slipping", params: { days: 21 }, channel: "whatsapp", body: "It's been a while, {{name}}. Come back this week and your chai is 20% off with {{code}}.", promoCode: "COMEBACK", cooldownDays: 60, active: false },
  { name: "Birthday chai", trigger: "birthday", params: {}, channel: "whatsapp", body: "Happy birthday {{name}}! 🎂 A free chai is waiting for you this week — just say it's your birthday at the counter.", cooldownDays: 300, active: false },
  { name: "Review ask (every 4th visit)", trigger: "post_visit_review", params: { everyNth: 4 }, channel: "sms", body: "Thanks for coming in, {{name}}! If you have 30 seconds, a Google review helps us a lot: {{review_url}}", cooldownDays: 30, active: false },
];

export async function ensureDefaultAutomations(brandId: string) {
  const existing = await db.select().from(automations).where(eq(automations.brandId, brandId));
  if (existing.length) return;
  await db.insert(automations).values(DEFAULT_AUTOMATIONS.map((a) => ({ ...a, brandId })));
  void promotions;
}

import { and, eq, gte, isNull, lte, inArray, sql, or } from "drizzle-orm";
import { db } from "@/db";
import { customers, loyaltyAccounts, orders, segments, type SegmentRules } from "@/db/schema";

/** Evaluate segment rules → customer rows. Consent + not unsubscribed + has phone/email is always enforced for sending. */
export async function evaluateSegment(brandId: string, rules: SegmentRules, opts: { forSending?: boolean } = {}) {
  const now = Date.now();
  const conds = [eq(customers.brandId, brandId)];
  if (rules.minVisits != null) conds.push(gte(customers.visits, rules.minVisits));
  if (rules.maxVisits != null) conds.push(lte(customers.visits, rules.maxVisits));
  if (rules.lastSeenWithinDays != null) conds.push(gte(customers.lastSeenAt, new Date(now - rules.lastSeenWithinDays * 86400000)));
  if (rules.lastSeenOlderThanDays != null) conds.push(lte(customers.lastSeenAt, new Date(now - rules.lastSeenOlderThanDays * 86400000)));
  if (rules.minLifetimeCents != null) conds.push(gte(customers.lifetimeCents, rules.minLifetimeCents));
  if (rules.consentRequired !== false || opts.forSending) { conds.push(eq(customers.marketingConsent, true)); conds.push(isNull(customers.unsubscribedAt)); }
  if (opts.forSending) conds.push(or(sql`${customers.phone} is not null`, sql`${customers.email} is not null`)!);
  if (rules.channelsUsed?.length) conds.push(sql`exists (select 1 from ${orders} o where o.customer_id = ${customers.id} and o.channel = any(${rules.channelsUsed}::channel[]))`);
  if (rules.channelsNotUsed?.length) conds.push(sql`not exists (select 1 from ${orders} o where o.customer_id = ${customers.id} and o.channel = any(${rules.channelsNotUsed}::channel[]))`);
  if (rules.locationIds?.length) conds.push(sql`exists (select 1 from ${orders} o where o.customer_id = ${customers.id} and o.location_id = any(${rules.locationIds}::text[]))`);
  if (rules.tier?.length) conds.push(sql`exists (select 1 from ${loyaltyAccounts} la where la.customer_id = ${customers.id} and la.tier = any(${rules.tier}::text[]))`);
  void inArray;
  return db.select().from(customers).where(and(...conds)).limit(20000);
}

export async function countSegment(brandId: string, rules: SegmentRules) {
  const rows = await evaluateSegment(brandId, rules);
  return rows.length;
}

export async function refreshSegmentCounts(brandId: string) {
  const list = await db.select().from(segments).where(eq(segments.brandId, brandId));
  for (const s of list) {
    const n = await countSegment(brandId, s.rules);
    await db.update(segments).set({ lastCount: n, lastCountedAt: new Date() }).where(eq(segments.id, s.id));
  }
}

/** Built-in segments every brand gets. */
export const SYSTEM_SEGMENTS: Array<{ name: string; description: string; rules: SegmentRules }> = [
  { name: "Regulars", description: "4+ visits in the last 30 days", rules: { minVisits: 4, lastSeenWithinDays: 30 } },
  { name: "Slipping", description: "2+ visits, not seen for 21–45 days", rules: { minVisits: 2, lastSeenOlderThanDays: 21, lastSeenWithinDays: 45 } },
  { name: "Lapsed", description: "Not seen for 45+ days", rules: { minVisits: 1, lastSeenOlderThanDays: 45 } },
  { name: "Never tried App Thru", description: "3+ visits, never ordered on App Thru", rules: { minVisits: 3, channelsNotUsed: ["app_thru"] } },
  { name: "VIP", description: "Loyalty tier VIP", rules: { tier: ["vip"] } },
  { name: "Everyone (consented)", description: "All customers with marketing consent", rules: {} },
];

export async function ensureSystemSegments(brandId: string) {
  const existing = await db.select().from(segments).where(and(eq(segments.brandId, brandId), eq(segments.system, true)));
  for (const s of SYSTEM_SEGMENTS) {
    if (!existing.some((e) => e.name === s.name)) await db.insert(segments).values({ brandId, name: s.name, description: s.description, rules: s.rules, system: true });
  }
}

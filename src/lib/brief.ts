/**
 * "What's going on" — a short situation brief written by the model from live data:
 * open actions, today's sales vs yesterday, who is on the floor, open problems, low stock.
 * Regenerated when the inputs change (hash) or after 60 minutes; cached in `briefs`.
 */
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { actionItems, briefs, ingredients, issues, locations, stockLevels, suppliers } from "@/db/schema";
import { todayForLocation } from "./today";
import { triageConfigured } from "./triage";

const MODEL = process.env.TRIAGE_MODEL ?? "claude-sonnet-5-5";

export async function lowStock(locationIds: string[]) {
  if (!locationIds.length) return [];
  const rows = await db
    .select({ locationId: stockLevels.locationId, ingredient: ingredients.name, unit: ingredients.unit, qty: stockLevels.qty, par: stockLevels.parLevel, supplier: suppliers.name, ingredientId: ingredients.id })
    .from(stockLevels)
    .innerJoin(ingredients, eq(ingredients.id, stockLevels.ingredientId))
    .leftJoin(suppliers, eq(suppliers.id, ingredients.supplierId))
    .where(and(inArray(stockLevels.locationId, locationIds), sql`${stockLevels.qty} < ${stockLevels.parLevel}`));
  return rows.map((r) => ({ ...r, qty: Number(r.qty), par: Number(r.par), short: Number(r.par) - Number(r.qty) }));
}

/** Low stock becomes ONE kitchen action per supplier per open store ("Order 6 items from Costco"), cleared when counts recover. */
export async function syncStockActions(locationIds: string[]) {
  const openLocs = await db.select({ id: locations.id, name: locations.name }).from(locations).where(and(inArray(locations.id, locationIds), eq(locations.status, "open")));
  const low = await lowStock(openLocs.map((l) => l.id));
  const name = new Map(openLocs.map((l) => [l.id, l.name]));
  const groups = new Map<string, typeof low>();
  for (const r of low) { const key = `stock:${r.locationId}:${(r.supplier ?? "usual supplier").toLowerCase().replace(/\W+/g, "-")}`; groups.set(key, [...(groups.get(key) ?? []), r]); }
  const keep = new Set<string>();
  for (const [key, items] of groups) {
    keep.add(key);
    const loc = items[0].locationId, supplier = items[0].supplier ?? "the usual supplier";
    const outOf = items.filter((i) => i.qty <= 0);
    const fmt = (n: number) => (n % 1 ? n.toFixed(1) : String(n));
    const title = `Order ${items.length} item${items.length > 1 ? "s" : ""} from ${supplier}`;
    const detail = `${name.get(loc) ?? ""}: ` + items.slice(0, 12).map((i) => `${i.ingredient} ${fmt(i.short)} ${i.unit}${i.qty <= 0 ? " (out)" : ""}`).join(" · ") + (items.length > 12 ? ` · +${items.length - 12} more` : "");
    const urgency = outOf.length ? "now" : "week";
    const existing = await db.query.actionItems.findFirst({ where: eq(actionItems.dedupeKey, key) });
    const data = { title, detail, urgency, suggestedAction: `Place the order with ${supplier}; receive it on the Inventory page so counts update and this card closes itself.`, locationId: loc, counterparty: supplier, lastSeenAt: new Date() };
    if (existing) { if (existing.status !== "dismissed") await db.update(actionItems).set({ ...data, status: existing.status === "done" ? "open" : existing.status }).where(eq(actionItems.id, existing.id)); }
    else await db.insert(actionItems).values({ dedupeKey: key, kind: "kitchen", ...data }).onConflictDoNothing();
  }
  const open = await db.select({ id: actionItems.id, key: actionItems.dedupeKey }).from(actionItems).where(and(eq(actionItems.kind, "kitchen"), inArray(actionItems.status, ["open", "snoozed"]), sql`${actionItems.dedupeKey} like 'stock:%'`));
  for (const o of open) if (!keep.has(o.key)) await db.update(actionItems).set({ status: "done", resolvedAt: new Date() }).where(eq(actionItems.id, o.id));
}

/** Open staff-reported problems become cards too (urgent ones in "now"). */
export async function syncProblemActions(locationIds: string[]) {
  if (!locationIds.length) return;
  const rows = await db.query.issues.findMany({ where: and(inArray(issues.locationId, locationIds), inArray(issues.status, ["open", "in_progress"])), with: { reporter: { columns: { name: true } } } });
  const locs = await db.select({ id: locations.id, name: locations.name }).from(locations);
  const name = new Map(locs.map((l) => [l.id, l.name]));
  const keep = new Set<string>();
  for (const i of rows) {
    const key = `problem:${i.id}`;
    keep.add(key);
    const existing = await db.query.actionItems.findFirst({ where: eq(actionItems.dedupeKey, key) });
    const data = { title: i.title, detail: `${name.get(i.locationId) ?? ""} · ${i.category} · reported by ${i.reporter?.name ?? "staff"}${i.details ? ` — ${i.details.slice(0, 200)}` : ""}`, urgency: i.priority === "urgent" ? "now" : "week", locationId: i.locationId, suggestedAction: "Open it under Problems: take it, fix it, resolve with a note so the reporter sees the outcome." };
    if (existing) { if (existing.status !== "dismissed") await db.update(actionItems).set({ ...data, status: "open", lastSeenAt: new Date() }).where(eq(actionItems.id, existing.id)); }
    else await db.insert(actionItems).values({ dedupeKey: key, kind: "problem", ...data }).onConflictDoNothing();
  }
  const open = await db.select({ id: actionItems.id, key: actionItems.dedupeKey }).from(actionItems).where(and(eq(actionItems.kind, "problem"), inArray(actionItems.status, ["open", "snoozed"])));
  for (const o of open) if (!keep.has(o.key)) await db.update(actionItems).set({ status: "done", resolvedAt: new Date() }).where(eq(actionItems.id, o.id));
}

export async function situationBrief(scope: "owner" | string, locationIds: string[], force = false) {
  if (!triageConfigured() || !locationIds.length) return null;
  const open = await db.query.actionItems.findMany({ where: and(inArray(actionItems.status, ["open"]), sql`(${actionItems.locationId} is null or ${actionItems.locationId} = any(${locationIds}))`), orderBy: [desc(actionItems.lastSeenAt)], limit: 60 });
  const locs = await db.select({ id: locations.id, name: locations.name }).from(locations).where(inArray(locations.id, locationIds));
  const todays = await Promise.all(locs.map(async (l) => { const t = await todayForLocation(l.id); return { store: l.name, salesToday: t.totalCents / 100, orders: t.totalOrders, yesterdaySameTime: t.yesterday.netCents / 100, onFloor: t.onFloor.length, shiftsToday: t.shifts.length, liveOrders: t.liveOrders }; }));
  const low = await lowStock(locationIds);
  const inputs = { date: new Date().toLocaleString("en-CA", { timeZone: "America/Vancouver", weekday: "long", hour: "numeric", minute: "2-digit" }), stores: todays, actions: open.map((a) => ({ kind: a.kind, urgency: a.urgency, title: a.title, store: locs.find((l) => l.id === a.locationId)?.name ?? null, amount: a.amountCents != null ? a.amountCents / 100 : null, due: a.dueDate, occurrences: a.occurrences, days_open: Math.round((Date.now() - a.firstSeenAt.getTime()) / 86400e3) })), lowStock: low.map((r) => `${locs.find((l) => l.id === r.locationId)?.name}: ${r.ingredient} ${r.qty}/${r.par} ${r.unit}`) };
  const hash = createHash("sha1").update(JSON.stringify({ ...inputs, date: undefined, hour: new Date().getHours() })).digest("hex");
  const last = await db.query.briefs.findFirst({ where: eq(briefs.scope, scope), orderBy: [desc(briefs.generatedAt)] });
  if (!force && last && last.inputsHash === hash && Date.now() - last.generatedAt.getTime() < 60 * 60000) return last;
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const res = await client.messages.create({
    model: MODEL, max_tokens: 500,
    system: "You are the operations chief of staff for The Chai Bar (chai cafés in Metro Vancouver). Write a situation brief for the owner in 3–6 short sentences, plain English, no bullet points, no headings, no greetings. Lead with money at risk or overdue, then today's trading vs yesterday, then staffing/kitchen, then the one thing to do first. Use exact figures from the data. Never invent anything not in the data; if a store has no sales feed, say so in four words, not more.",
    messages: [{ role: "user", content: JSON.stringify(inputs) }],
  });
  const text = res.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n").trim();
  if (!text) return last ?? null;
  const [row] = await db.insert(briefs).values({ scope, text, inputsHash: hash, model: MODEL }).returning();
  return row;
}

export async function latestBrief(scope: string) {
  return db.query.briefs.findFirst({ where: eq(briefs.scope, scope), orderBy: [desc(briefs.generatedAt)] });
}
export { isNull };

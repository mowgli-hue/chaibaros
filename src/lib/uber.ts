/**
 * Uber Eats Marketplace API client.
 *
 * Env: UBER_CLIENT_ID, UBER_CLIENT_SECRET, UBER_ENV ("sandbox" default | "production"), UBER_WEBHOOK_SECRET.
 * Sandbox: sandbox-login.uber.com + test-api.uber.com (scopes auto-granted). Production: auth.uber.com + api.uber.com
 * (scopes whitelisted by Uber after verification).
 *
 * Flow: orders.notification webhook (stored in webhook_inbox by /api/webhooks/uber) → processUberEvents() fetches the
 * order, creates it under channel uber_eats for the mapped store, and accepts it within Uber's 11.5-minute window.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { locationIntegrations, orders, webhookInbox } from "@/db/schema";
import { createOrder } from "./orders";

export function uberEnv() {
  const env = process.env.UBER_ENV === "production" ? "production" : "sandbox";
  return env === "production"
    ? { env, auth: "https://auth.uber.com/oauth/v2/token", api: "https://api.uber.com" }
    : { env, auth: "https://sandbox-login.uber.com/oauth/v2/token", api: "https://test-api.uber.com" };
}
export function uberConfigured() {
  return Boolean(process.env.UBER_CLIENT_ID && process.env.UBER_CLIENT_SECRET);
}

let cached: { token: string; exp: number; scope: string } | null = null;
const SCOPES = "eats.store eats.order eats.store.orders.read eats.store.status.write eats.report";

export async function uberToken(scope = SCOPES) {
  if (cached && cached.scope === scope && cached.exp > Date.now() + 60_000) return cached.token;
  const { auth } = uberEnv();
  const body = new URLSearchParams({ client_id: process.env.UBER_CLIENT_ID ?? "", client_secret: process.env.UBER_CLIENT_SECRET ?? "", grant_type: "client_credentials", scope });
  const r = await fetch(auth, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw new Error(`Uber auth ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as { access_token: string; expires_in: number; scope?: string };
  cached = { token: j.access_token, exp: Date.now() + j.expires_in * 1000, scope };
  return j.access_token;
}

async function uber<T>(path: string, init: RequestInit = {}, scope?: string): Promise<T> {
  const { api } = uberEnv();
  const url = path.startsWith("http") ? path : `${api}${path}`;
  const token = await uberToken(scope);
  const r = await fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`Uber ${init.method ?? "GET"} ${path} → ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const text = await r.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export type UberStore = { store_id: string; name: string; external_store_id?: string; location?: { address?: string; city?: string } ; partner_store_id?: string };

/** Stores this app can see (sandbox test stores, or provisioned merchant stores in production). */
export async function listUberStores(): Promise<UberStore[]> {
  const j = await uber<{ stores?: UberStore[] }>("/v1/eats/stores");
  return j.stores ?? [];
}

export async function getUberOrder(orderIdOrHref: string) {
  const path = orderIdOrHref.startsWith("http") ? orderIdOrHref : `/v2/eats/order/${orderIdOrHref}`;
  return uber<Record<string, unknown>>(path);
}
export async function acceptUberOrder(orderId: string, externalReferenceId?: string, reason = "accepted") {
  return uber(`/v1/eats/orders/${orderId}/accept_pos_order`, { method: "POST", body: JSON.stringify({ reason, ...(externalReferenceId ? { external_reference_id: externalReferenceId } : {}) }) });
}
export async function denyUberOrder(orderId: string, explanation = "Store cannot fulfil this order right now", code = "STORE_CLOSED") {
  return uber(`/v1/eats/orders/${orderId}/deny_pos_order`, { method: "POST", body: JSON.stringify({ reason: { explanation, code } }) });
}
export async function setUberStoreStatus(storeId: string, status: "ONLINE" | "PAUSED", reason?: string) {
  return uber(`/v1/eats/store/${storeId}/status`, { method: "POST", body: JSON.stringify({ status, ...(reason ? { reason } : {}) }) });
}

// ---------------------------------------------------------------------------
// Store ↔ location mapping lives in location_integrations (provider uber_eats, config.storeId, config.autoAccept)
// ---------------------------------------------------------------------------
export async function uberMappings() {
  return db.select().from(locationIntegrations).where(eq(locationIntegrations.provider, "uber_eats"));
}
export async function mapUberStore(locationId: string, storeId: string, storeName: string) {
  const existing = await db.query.locationIntegrations.findFirst({ where: and(eq(locationIntegrations.locationId, locationId), eq(locationIntegrations.provider, "uber_eats")) });
  const config = { ...(existing?.config ?? {}), storeId, storeName, env: uberEnv().env };
  if (existing) await db.update(locationIntegrations).set({ config, status: "connected" }).where(eq(locationIntegrations.id, existing.id));
  else await db.insert(locationIntegrations).values({ locationId, provider: "uber_eats", config, status: "connected" });
}
export async function unmapUberStore(locationId: string) {
  await db.delete(locationIntegrations).where(and(eq(locationIntegrations.locationId, locationId), eq(locationIntegrations.provider, "uber_eats")));
}

// ---------------------------------------------------------------------------
// Order mapping: Uber v2 order → our createOrder input. Defensive: field names differ between v1 and v2.
// ---------------------------------------------------------------------------
type Any = Record<string, unknown>;
const g = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((a, k) => (a && typeof a === "object" ? (a as Any)[k] : undefined), o);
const cents = (v: unknown): number => (typeof v === "number" ? Math.round(v) : typeof v === "object" && v && typeof (v as Any).amount === "number" ? Math.round((v as Any).amount as number) : 0);

export function mapUberOrder(o: Any, locationId: string) {
  const id = String(o.id ?? g(o, "order.id") ?? "");
  const displayId = (o.display_id as string | undefined) ?? (g(o, "display_id") as string | undefined);
  const carts = (o.carts as Any[] | undefined) ?? (o.cart ? [o.cart as Any] : []);
  const items = carts.flatMap((c) => ((c.items as Any[]) ?? []).map((it) => {
    const qty = Number(g(it, "quantity.in_sellable_unit.quantity") ?? g(it, "quantity.in_sellable_unit") ?? it.quantity ?? 1) || 1;
    const unit = cents(g(it, "price.unit_price.amount") ?? g(it, "price.unit_price") ?? g(it, "price.base_unit_price") ?? it.price);
    const mods = ((it.selected_modifier_groups as Any[]) ?? []).flatMap((gp) => ((gp.selected_items as Any[]) ?? []).map((m) => ({ name: String(m.title ?? m.name ?? "modifier"), price_cents: cents(g(m, "price.unit_price.amount") ?? g(m, "price.unit_price") ?? m.price) })));
    return { name: String(it.title ?? it.name ?? "Item"), qty, unit_price_cents: unit, modifiers: mods, notes: (it.special_instructions as string | undefined) ?? undefined, external_id: (it.external_data as string | undefined) ?? (it.id as string | undefined) };
  }));
  const charges = (g(o, "payment.charges") as Any) ?? {};
  const subtotal = cents(charges.sub_total ?? charges.subtotal) || items.reduce((a, i) => a + i.unit_price_cents * i.qty + i.modifiers.reduce((x, m) => x + m.price_cents, 0), 0);
  const tax = cents(charges.tax);
  const tip = cents(charges.tip);
  const total = cents(charges.total) || subtotal + tax + tip;
  const ftype = String(o.fulfillment_type ?? o.type ?? "").toUpperCase();
  const fulfilment: "delivery" | "pickup" | "dine_in" = /PICK|TAKE/.test(ftype) ? "pickup" : /DINE/.test(ftype) ? "dine_in" : "delivery";
  const customer = ((o.customers as Any[]) ?? [])[0] ?? (o.eater as Any) ?? {};
  const name = String(g(customer, "name.display_name") ?? [customer.first_name, customer.last_name].filter(Boolean).join(" ") ?? "").trim() || undefined;
  const phone = (g(customer, "contact.phone.number") as string | undefined) ?? (customer.phone as string | undefined);
  const placedAt = (o.placed_at as string | undefined) ?? (g(o, "ordering_platform.placed_at") as string | undefined) ?? new Date().toISOString();
  const instructions = [o.special_instructions, g(o, "deliveries.0.instructions"), g(o, "eater.delivery.notes")].filter(Boolean).join(" · ") || undefined;
  return {
    idempotency_key: `uber:${id}`,
    channel: "uber_eats" as const,
    external_id: id,
    location_id: locationId,
    fulfilment: { type: fulfilment },
    customer: name || phone ? { name, phone } : undefined,
    items,
    totals: { subtotal_cents: subtotal, discount_cents: 0, gst_cents: tax, pst_cents: 0, tip_cents: tip, fee_cents: 0, commission_cents: 0, total_cents: total },
    payment: { status: "paid" as const, provider: "uber_eats", reference: displayId ?? id, tender: "card" as const },
    notes: [displayId ? `Uber #${displayId}` : null, instructions].filter(Boolean).join(" · ") || undefined,
    placed_at: new Date(placedAt).toISOString(),
    status: "received" as const,
    raw: o,
  };
}

// ---------------------------------------------------------------------------
// Worker: drain unprocessed uber_eats webhook events
// ---------------------------------------------------------------------------
export async function processUberEvents(limit = 50) {
  const out = { processed: 0, orders: 0, accepted: 0, cancelled: 0, errors: [] as string[] };
  if (!uberConfigured()) return out;
  const events = await db.select().from(webhookInbox).where(and(eq(webhookInbox.provider, "uber_eats"), isNull(webhookInbox.processedAt))).orderBy(webhookInbox.receivedAt).limit(limit);
  if (!events.length) return out;
  const maps = await uberMappings();
  const byStore = new Map(maps.map((m) => [String((m.config as Any).storeId), m]));
  for (const ev of events) {
    try {
      const p = ev.payload as Any;
      const type = ev.eventType;
      const storeId = String(g(p, "meta.user_id") ?? g(p, "meta.store_id") ?? "");
      const resourceId = String(g(p, "meta.resource_id") ?? "");
      if (type === "orders.notification" || type === "orders.scheduled.notification") {
        const m = byStore.get(storeId);
        if (!m) throw new Error(`no store mapping for Uber store ${storeId}`);
        const order = await getUberOrder((p.resource_href as string | undefined) ?? resourceId);
        const input = mapUberOrder(order, m.locationId);
        const res = await createOrder(input, null);
        out.orders++;
        const auto = (m.config as Any).autoAccept !== "false";
        if (res.created && auto) {
          await acceptUberOrder(resourceId, res.order.id);
          await db.update(orders).set({ status: "accepted" }).where(eq(orders.id, res.order.id));
          out.accepted++;
        }
      } else if (type === "orders.cancel" || type === "orders.failure") {
        const r = await db.update(orders).set({ status: "cancelled" }).where(and(eq(orders.channel, "uber_eats"), eq(orders.externalId, resourceId))).returning({ id: orders.id });
        if (r.length) out.cancelled++;
      } else if (type === "store.provisioned") {
        // Nothing to do until an owner maps the store on Integrations; keep the event as a record.
      }
      await db.update(webhookInbox).set({ processedAt: new Date(), error: null }).where(eq(webhookInbox.id, ev.id));
      out.processed++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      out.errors.push(msg);
      await db.update(webhookInbox).set({ error: msg.slice(0, 500), processedAt: /no store mapping|404/.test(msg) ? new Date() : null }).where(eq(webhookInbox.id, ev.id));
    }
  }
  return out;
}

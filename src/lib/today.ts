import { and, asc, count, desc, eq, gte, inArray, isNull, lt, sql, sum } from "drizzle-orm";
import { db } from "@/db";
import { orders, shifts, timeEntries, users, employeeProfiles, locationIntegrations } from "@/db/schema";
import { listIssues } from "./issues";

/** The store's business day. Stores run 7:00 → 2:30, so "today" starts at 5 a.m. local and
 *  anything before that belongs to yesterday. */
export function businessDayRange(now = new Date()) {
  const start = new Date(now);
  start.setHours(5, 0, 0, 0);
  if (now < start) start.setDate(start.getDate() - 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

export type ChannelRow = { channel: string; n: number; netCents: number };

export type FeedState = { state: "live" | "delayed" | "error" | "disconnected"; lastSyncAt: Date | null; minutesAgo: number | null; error: string | null };

/** State of each store's POS feed. "live" = synced in the last 15 minutes. Anything else is said out loud, never shown as $0. */
export async function posFeedStates(locationIds: string[]): Promise<Record<string, FeedState>> {
  const out: Record<string, FeedState> = {};
  for (const id of locationIds) out[id] = { state: "disconnected", lastSyncAt: null, minutesAgo: null, error: null };
  if (!locationIds.length) return out;
  const rows = await db
    .select({ locationId: locationIntegrations.locationId, status: locationIntegrations.status, lastSyncAt: locationIntegrations.lastSyncAt, lastError: locationIntegrations.lastError })
    .from(locationIntegrations)
    .where(and(inArray(locationIntegrations.locationId, locationIds), eq(locationIntegrations.provider, "clover")));
  for (const r of rows) {
    if (r.status === "disconnected") continue;
    const mins = r.lastSyncAt ? Math.round((Date.now() - r.lastSyncAt.getTime()) / 60000) : null;
    const state: FeedState["state"] = r.status === "error" ? "error" : mins != null && mins <= 15 ? "live" : "delayed";
    out[r.locationId] = { state, lastSyncAt: r.lastSyncAt, minutesAgo: mins, error: r.lastError ?? null };
  }
  return out;
}

/** Stores with a POS feed at all (live, delayed or erroring). */
export async function connectedPosLocations(locationIds: string[]) {
  const states = await posFeedStates(locationIds);
  return new Set(Object.entries(states).filter(([, s]) => s.state !== "disconnected").map(([id]) => id));
}

export function feedLabel(f: FeedState) {
  if (f.state === "live") return `Clover feed live · synced ${f.minutesAgo === 0 ? "just now" : `${f.minutesAgo} min ago`}`;
  if (f.state === "delayed") return `Clover feed delayed · last sync ${f.minutesAgo != null ? `${f.minutesAgo} min ago` : "never"}`;
  if (f.state === "error") return `Clover feed error · ${f.error ?? "see Integrations"}`;
  return "No POS feed · data unavailable";
}

export async function todayForLocation(locationId: string, now = new Date()) {
  const { start, end } = businessDayRange(now);
  const inDay = and(eq(orders.locationId, locationId), gte(orders.placedAt, start), lt(orders.placedAt, end), sql`${orders.status} <> 'cancelled'`);

  const byChannel = await db
    .select({ channel: orders.channel, n: count(), netCents: sum(orders.totalCents) })
    .from(orders)
    .where(inDay)
    .groupBy(orders.channel)
    .orderBy(desc(count()));

  const byHour = await db
    .select({ hour: sql<number>`extract(hour from ${orders.placedAt} at time zone 'America/Vancouver')::int`, n: count() })
    .from(orders)
    .where(inDay)
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  const [live] = await db
    .select({ n: count() })
    .from(orders)
    .where(and(eq(orders.locationId, locationId), inArray(orders.status, ["received", "accepted", "preparing", "ready"])));

  const onFloor = await db
    .select({ userId: users.id, name: users.name, position: employeeProfiles.position, since: timeEntries.clockIn })
    .from(timeEntries)
    .innerJoin(users, eq(users.id, timeEntries.userId))
    .leftJoin(employeeProfiles, eq(employeeProfiles.userId, users.id))
    .where(and(eq(timeEntries.locationId, locationId), isNull(timeEntries.clockOut)))
    .orderBy(asc(timeEntries.clockIn));

  const todaysShifts = await db.query.shifts.findMany({
    where: and(eq(shifts.locationId, locationId), gte(shifts.startsAt, start), lt(shifts.startsAt, end)),
    orderBy: [asc(shifts.startsAt)],
    with: { user: { columns: { id: true, name: true } } },
  });

  const problems = await listIssues([locationId], { status: ["open", "in_progress"], limit: 6 });

  // Yesterday same window, for the comparison line.
  const yStart = new Date(start); yStart.setDate(yStart.getDate() - 1);
  const yEnd = new Date(start);
  const yNowCut = new Date(now); yNowCut.setDate(yNowCut.getDate() - 1);
  const [yesterdaySameTime] = await db
    .select({ n: count(), netCents: sum(orders.totalCents) })
    .from(orders)
    .where(and(eq(orders.locationId, locationId), gte(orders.placedAt, yStart), lt(orders.placedAt, yNowCut < yEnd ? yNowCut : yEnd), sql`${orders.status} <> 'cancelled'`));

  const channels: ChannelRow[] = byChannel.map((r) => ({ channel: r.channel, n: r.n, netCents: Number(r.netCents ?? 0) }));
  const totalOrders = channels.reduce((a, c) => a + c.n, 0);
  const totalCents = channels.reduce((a, c) => a + c.netCents, 0);

  return {
    range: { start, end },
    channels,
    byHour: byHour.map((h) => ({ hour: h.hour, n: h.n })),
    totalOrders,
    totalCents,
    liveOrders: live?.n ?? 0,
    onFloor,
    shifts: todaysShifts,
    problems,
    yesterday: { n: yesterdaySameTime?.n ?? 0, netCents: Number(yesterdaySameTime?.netCents ?? 0) },
  };
}

export const CHANNEL_LABEL: Record<string, string> = {
  counter: "Walk-in",
  clover: "Walk-in (Clover)",
  app_thru: "App Thru",
  vlink: "Vlink",
  tiffingo: "TiffinGo",
  uber_eats: "Uber Eats",
  doordash: "DoorDash",
  skip: "Skip",
  other: "Other",
};

"use server";

import { and, eq, isNull } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "@/db";
import { memberships, timeEntries, trainingModules, trainingProgress, users } from "@/db/schema";
import { requireViewer, roleAt } from "@/lib/access";

export type PunchResult = { ok: true; name: string; action: "in" | "out"; time: string; hint?: string } | { ok: false; error: string };

async function punchUser(locationId: string, user: { id: string; name: string | null }): Promise<PunchResult> {
  const open = await db.query.timeEntries.findFirst({ where: (t, { and, eq, isNull }) => and(eq(t.userId, user.id), isNull(t.clockOut)) });
  const time = new Date().toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit", timeZone: "America/Vancouver" });
  if (open) {
    await db.update(timeEntries).set({ clockOut: new Date() }).where(and(eq(timeEntries.id, open.id), isNull(timeEntries.clockOut)));
    return { ok: true, name: user.name ?? "Staff", action: "out", time, hint: "Declare cash tips in the Team app → Home." };
  }
  // Gate: required-before-first-shift training not passed → warn (still allow, manager decides).
  const required = await db.select({ id: trainingModules.id, title: trainingModules.title }).from(trainingModules).where(and(eq(trainingModules.requiredBeforeFirstShift, true), eq(trainingModules.active, true)));
  const passed = await db.select({ moduleId: trainingProgress.moduleId }).from(trainingProgress).where(and(eq(trainingProgress.userId, user.id), eq(trainingProgress.status, "passed")));
  const missing = required.filter((r) => !passed.some((p) => p.moduleId === r.id));
  const now = new Date();
  const shift = await db.query.shifts.findFirst({ where: (s, { and, eq, gte, lte }) => and(eq(s.userId, user.id), eq(s.locationId, locationId), lte(s.startsAt, new Date(now.getTime() + 3600000)), gte(s.endsAt, now)) });
  await db.insert(timeEntries).values({ userId: user.id, locationId, shiftId: shift?.id ?? null, clockIn: now });
  return { ok: true, name: user.name ?? "Staff", action: "in", time, hint: missing.length ? `Training still due: ${missing.map((m) => m.title).join(", ")}` : shift ? undefined : "No shift scheduled now — manager will see this." };
}

export async function punchPin(locationId: string, pin: string): Promise<PunchResult> {
  const viewer = await requireViewer();
  if (!roleAt(viewer, locationId)) return { ok: false, error: "This device isn't signed in for this store" };
  const members = await db.select({ id: users.id, name: users.name, pinHash: users.pinHash, active: users.active }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.locationId, locationId));
  for (const m of members) if (m.active && m.pinHash && (await bcrypt.compare(pin, m.pinHash))) return punchUser(locationId, m);
  return { ok: false, error: "PIN not recognised" };
}

export async function punchQr(locationId: string, payload: string): Promise<PunchResult> {
  const viewer = await requireViewer();
  if (!roleAt(viewer, locationId)) return { ok: false, error: "This device isn't signed in for this store" };
  let data: { t?: string; id?: string };
  try { data = JSON.parse(payload); } catch { return { ok: false, error: "Not a staff badge" }; }
  if (data.t !== "chaibar-staff" || !data.id) return { ok: false, error: "Not a staff badge" };
  const [m] = await db.select({ id: users.id, name: users.name, active: users.active }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.locationId, locationId), eq(memberships.userId, data.id)));
  if (!m || !m.active) return { ok: false, error: "Badge not valid at this store" };
  return punchUser(locationId, m);
}

import { createHash } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { staffTokens, users } from "@/db/schema";

/** Cookie that carries the employee-app session (a staff_tokens row with no API client). */
export const STAFF_COOKIE = "cb_staff";
export const STAFF_COOKIE_DAYS = 30;

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

export async function userFromStaffToken(token: string) {
  const row = await db.query.staffTokens.findFirst({ where: and(eq(staffTokens.tokenHash, hash(token)), isNull(staffTokens.revokedAt), gt(staffTokens.expiresAt, new Date())) });
  if (!row) return null;
  const [u] = await db.select().from(users).where(eq(users.id, row.userId));
  if (!u || !u.active) return null;
  // Touch at most every few minutes to avoid a write per request.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 5 * 60000) await db.update(staffTokens).set({ lastUsedAt: new Date() }).where(eq(staffTokens.id, row.id));
  return u;
}

export async function revokeStaffTokenByValue(token: string) {
  await db.update(staffTokens).set({ revokedAt: new Date() }).where(eq(staffTokens.tokenHash, hash(token)));
}

/** Sign the person out of every phone: called on PIN reset and deactivation. */
export async function revokeAllStaffTokens(userId: string) {
  await db.update(staffTokens).set({ revokedAt: new Date() }).where(and(eq(staffTokens.userId, userId), isNull(staffTokens.revokedAt)));
}

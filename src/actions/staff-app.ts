"use server";

import { z } from "zod";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { availability, timeEntries } from "@/db/schema";
import { requireViewer, roleAt } from "@/lib/access";
import { clearLimit, issueStaffToken, rateLimited } from "@/lib/staff-auth";
import { STAFF_COOKIE, STAFF_COOKIE_DAYS, revokeStaffTokenByValue } from "@/lib/staff-session";
import { createIssue } from "@/lib/issues";
import { issueCategoryEnum } from "@/db/schema";
import { env } from "@/lib/env";

// ---------- sign in / out ----------

export async function staffLogin(_prev: { error?: string } | undefined, formData: FormData): Promise<{ error?: string }> {
  const identifier = String(formData.get("identifier") ?? "").trim();
  const pin = String(formData.get("pin") ?? "").trim();
  if (identifier.length < 3 || !/^\d{4,6}$/.test(pin)) return { error: "Enter your mobile number (or email) and your 4–6 digit PIN." };
  const key = `pin:${identifier.toLowerCase()}`;
  if (rateLimited(key)) return { error: "Too many tries. Wait 10 minutes or ask a manager to reset your PIN." };
  const r = await issueStaffToken(identifier, pin, null, "web");
  if (!r) return { error: "That number or PIN isn't right. Ask your manager if you don't have a PIN yet." };
  clearLimit(key);
  (await cookies()).set(STAFF_COOKIE, r.token, { httpOnly: true, sameSite: "lax", secure: env.appUrl.startsWith("https:"), path: "/", maxAge: STAFF_COOKIE_DAYS * 86400 });
  redirect("/app");
}

export async function staffLogout() {
  const jar = await cookies();
  const t = jar.get(STAFF_COOKIE)?.value;
  if (t) await revokeStaffTokenByValue(t);
  jar.delete(STAFF_COOKIE);
  redirect("/app/login");
}

// ---------- clock ----------

export async function appClockIn(formData: FormData) {
  const viewer = await requireViewer();
  const locationId = String(formData.get("locationId"));
  if (!roleAt(viewer, locationId)) throw new Error("Not your store");
  const open = await db.query.timeEntries.findFirst({ where: and(eq(timeEntries.userId, viewer.id), isNull(timeEntries.clockOut)) });
  if (!open) {
    const now = new Date();
    const shift = await db.query.shifts.findFirst({
      where: (s, { and, eq, gte, lte }) => and(eq(s.userId, viewer.id), eq(s.locationId, locationId), lte(s.startsAt, new Date(now.getTime() + 60 * 60000)), gte(s.endsAt, now)),
    });
    await db.insert(timeEntries).values({ userId: viewer.id, locationId, shiftId: shift?.id ?? null, clockIn: now });
  }
  revalidatePath("/app");
  revalidatePath("/me");
}

export async function appClockOut(formData: FormData) {
  const viewer = await requireViewer();
  const breakMin = Math.max(0, Math.min(180, Number(formData.get("breakMin") ?? 0) || 0));
  await db.update(timeEntries).set({ clockOut: new Date(), breakMin }).where(and(eq(timeEntries.userId, viewer.id), isNull(timeEntries.clockOut)));
  revalidatePath("/app");
  revalidatePath("/me");
}

// ---------- availability ----------

const timeToMin = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
};

/** Replaces the week: one row per ticked weekday with its from/to. */
export async function saveAvailability(formData: FormData) {
  const viewer = await requireViewer();
  const rows: Array<typeof availability.$inferInsert> = [];
  for (let d = 0; d < 7; d++) {
    if (!formData.get(`on_${d}`)) continue;
    const from = String(formData.get(`from_${d}`) || "07:00");
    const to = String(formData.get(`to_${d}`) || "02:30");
    const s = timeToMin(from);
    let e = timeToMin(to);
    if (e <= s) e += 1440; // ends after midnight (store closes 2:30 a.m.)
    rows.push({ userId: viewer.id, weekday: d, startMin: s, endMin: e });
  }
  const note = String(formData.get("note") ?? "").trim();
  if (note && rows.length) rows[0].note = note;
  await db.transaction(async (tx) => {
    await tx.delete(availability).where(eq(availability.userId, viewer.id));
    if (rows.length) await tx.insert(availability).values(rows);
  });
  revalidatePath("/app/availability");
  redirect("/app/availability?saved=1");
}

// ---------- report a problem ----------

const issueSchema = z.object({
  locationId: z.string().min(1),
  category: z.enum(issueCategoryEnum.enumValues),
  priority: z.enum(["normal", "urgent"]).default("normal"),
  title: z.string().trim().min(3).max(140),
  details: z.string().trim().max(2000).optional(),
});

export async function reportIssue(formData: FormData) {
  const viewer = await requireViewer();
  const d = issueSchema.parse({
    locationId: formData.get("locationId"),
    category: formData.get("category") ?? "other",
    priority: formData.get("urgent") ? "urgent" : "normal",
    title: formData.get("title"),
    details: formData.get("details") || undefined,
  });
  if (!roleAt(viewer, d.locationId)) throw new Error("Not your store");
  await createIssue(viewer, d);
  revalidatePath("/app/report");
  revalidatePath("/issues");
  redirect("/app/report?sent=1");
}

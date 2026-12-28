"use server";

import crypto from "node:crypto";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, inArray, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { auth } from "@/auth";
import { db } from "@/db";
import { auditLog, employeeProfiles, invites, locations, memberships, users } from "@/db/schema";
import { assertManage, canSeePay, requireViewer } from "@/lib/access";
import { revokeAllStaffTokens } from "@/lib/staff-session";
import { env } from "@/lib/env";
import { sendMail, layout, button } from "@/lib/mail";
import { assignEmployeeNumber } from "@/lib/employee";

const inviteSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  role: z.enum(["owner", "manager", "shift_lead", "staff"]),
  locationIds: z.array(z.string()).min(1),
  hourlyRate: z.coerce.number().min(0).optional(),
});

export async function createInvite(formData: FormData) {
  const viewer = await requireViewer();
  const data = inviteSchema.parse({
    email: String(formData.get("email")).trim().toLowerCase(),
    name: formData.get("name"),
    role: formData.get("role"),
    locationIds: formData.getAll("locationIds").map(String),
    hourlyRate: formData.get("hourlyRate") || undefined,
  });
  data.locationIds.forEach((id) => assertManage(viewer, id));
  if (data.role === "owner" && !viewer.isOwner && !viewer.isFranchisor) throw new Error("Only owners can invite owners");

  const [loc] = await db.select().from(locations).where(eq(locations.id, data.locationIds[0]));
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);

  await db.insert(invites).values({
    email: data.email,
    name: data.name,
    role: data.role,
    organizationId: loc.organizationId,
    brandId: loc.brandId,
    locationIds: data.locationIds,
    hourlyRateCents: data.hourlyRate != null ? Math.round(data.hourlyRate * 100) : null,
    token,
    invitedBy: viewer.id,
    expiresAt,
  });

  const url = `${env.appUrl}/invite/${token}`;
  await sendMail({
    to: data.email,
    subject: `You're invited to ${env.appName}`,
    text: `${viewer.name ?? "Your manager"} invited you to ${env.appName} as ${data.role}. Accept: ${url}`,
    html: layout(
      `Join ${loc.name}`,
      `<p>${viewer.name ?? "Your manager"} invited you to <b>${env.appName}</b> as <b>${data.role.replace("_", " ")}</b>.</p>
       <p>You'll use it to see your shifts, set availability and clock in.</p>${button(url, "Accept invite")}
       <p style="font-size:12px;color:#777">Link expires in 7 days.</p>`,
    ),
  });

  await db.insert(auditLog).values({ actorId: viewer.id, locationId: data.locationIds[0], entity: "invite", entityId: data.email, action: "create", diff: { role: data.role } });
  revalidatePath("/staff");
}

/** Called from /invite/[token] once the invitee is signed in with the invited email. */
export async function acceptInvite(token: string) {
  const session = await auth();
  if (!session?.user?.id || !session.user.email) redirect(`/login?callbackUrl=/invite/${token}`);
  const invite = await db.query.invites.findFirst({ where: (i, { eq }) => eq(i.token, token) });
  if (!invite) throw new Error("Invite not found");
  if (invite.acceptedAt) redirect("/dashboard");
  if (invite.expiresAt < new Date()) throw new Error("Invite expired");
  if (invite.email !== session.user.email.toLowerCase()) throw new Error("Sign in with the invited email address");

  const userId = session.user.id;
  await db.transaction(async (tx) => {
    if (invite.name) await tx.update(users).set({ name: invite.name }).where(and(eq(users.id, userId)));
    if (invite.role === "owner") {
      await tx.insert(memberships).values({ userId, role: "owner", organizationId: invite.organizationId }).onConflictDoNothing();
    } else {
      for (const locationId of invite.locationIds) {
        await tx.insert(memberships).values({ userId, role: invite.role, locationId }).onConflictDoNothing();
      }
    }
    if (invite.organizationId) {
      await tx
        .insert(employeeProfiles)
        .values({ userId, organizationId: invite.organizationId, hourlyRateCents: invite.hourlyRateCents, startDate: new Date() })
        .onConflictDoNothing();
    }
    await tx.update(invites).set({ acceptedAt: new Date() }).where(eq(invites.id, invite.id));
  });
  if (invite.organizationId) await assignEmployeeNumber(userId, invite.organizationId);
  redirect("/app");
}

export async function updateMember(formData: FormData) {
  const viewer = await requireViewer();
  const userId = String(formData.get("userId"));
  const locationId = String(formData.get("locationId"));
  const role = z.enum(["manager", "shift_lead", "staff"]).parse(formData.get("role"));
  assertManage(viewer, locationId);
  // Pay is owner-only: a manager's form never carries a rate, and one that does is ignored.
  const hourlyRate = canSeePay(viewer, locationId) && formData.get("hourlyRate") ? Number(formData.get("hourlyRate")) : null;

  await db.transaction(async (tx) => {
    await tx.delete(memberships).where(and(eq(memberships.userId, userId), eq(memberships.locationId, locationId)));
    await tx.insert(memberships).values({ userId, role, locationId });
    if (hourlyRate != null) {
      const [loc] = await tx.select().from(locations).where(eq(locations.id, locationId));
      await tx
        .insert(employeeProfiles)
        .values({ userId, organizationId: loc.organizationId, hourlyRateCents: Math.round(hourlyRate * 100) })
        .onConflictDoUpdate({ target: employeeProfiles.userId, set: { hourlyRateCents: Math.round(hourlyRate * 100) } });
    }
    await tx.insert(auditLog).values({ actorId: viewer.id, locationId, entity: "membership", entityId: userId, action: "update", diff: { role, hourlyRate } });
  });
  revalidatePath("/staff");
}

export async function removeFromLocation(formData: FormData) {
  const viewer = await requireViewer();
  const userId = String(formData.get("userId"));
  const locationId = String(formData.get("locationId"));
  assertManage(viewer, locationId);
  await db.delete(memberships).where(and(eq(memberships.userId, userId), eq(memberships.locationId, locationId)));
  await db.insert(auditLog).values({ actorId: viewer.id, locationId, entity: "membership", entityId: userId, action: "remove" });
  revalidatePath("/staff");
}

export async function deactivateUser(formData: FormData) {
  const viewer = await requireViewer();
  const userId = String(formData.get("userId"));
  // Must manage every location this user belongs to within the viewer's visible set.
  const rows = await db.select().from(memberships).where(eq(memberships.userId, userId));
  const locIds = rows.map((r) => r.locationId).filter((x): x is string => Boolean(x));
  locIds.forEach((id) => assertManage(viewer, id));
  await db.update(users).set({ active: false, pinHash: null }).where(eq(users.id, userId));
  await revokeAllStaffTokens(userId);
  await db.update(employeeProfiles).set({ endDate: new Date() }).where(eq(employeeProfiles.userId, userId));
  await db.insert(auditLog).values({ actorId: viewer.id, entity: "user", entityId: userId, action: "deactivate" });
  revalidatePath("/staff");
}

/** Anyone can set their own PIN; managers can reset a staff member's PIN. */
export async function setPin(formData: FormData) {
  const viewer = await requireViewer();
  const userId = String(formData.get("userId") ?? viewer.id);
  const pin = String(formData.get("pin"));
  if (!/^\d{4,6}$/.test(pin)) throw new Error("PIN must be 4–6 digits");
  if (userId !== viewer.id) {
    const rows = await db.select().from(memberships).where(eq(memberships.userId, userId));
    const locIds = rows.map((r) => r.locationId).filter((x): x is string => Boolean(x));
    if (!locIds.length) throw new Error("User has no store");
    locIds.forEach((id) => assertManage(viewer, id));
  }
  await db.update(users).set({ pinHash: await bcrypt.hash(pin, 10) }).where(eq(users.id, userId));
  // A manager's reset signs the person out everywhere; changing your own PIN keeps your current phone signed in.
  if (userId !== viewer.id) await revokeAllStaffTokens(userId);
  await db.insert(auditLog).values({ actorId: viewer.id, entity: "user", entityId: userId, action: userId === viewer.id ? "pin_change" : "pin_reset" });
  revalidatePath("/staff");
  revalidatePath("/me");
}

export async function resendInvite(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("inviteId"));
  const invite = await db.query.invites.findFirst({ where: (i, { eq }) => eq(i.id, id) });
  if (!invite) return;
  invite.locationIds.forEach((l) => assertManage(viewer, l));
  const url = `${env.appUrl}/invite/${invite.token}`;
  await db.update(invites).set({ expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000) }).where(eq(invites.id, id));
  await sendMail({ to: invite.email, subject: `Reminder: join ${env.appName}`, text: url, html: layout("Your invite", button(url, "Accept invite")) });
}

export async function listStaffForLocations(locationIds: string[]) {
  if (!locationIds.length) return [];
  return db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      phone: users.phone,
      active: users.active,
      hasPin: users.pinHash,
      role: memberships.role,
      locationId: memberships.locationId,
      position: employeeProfiles.position,
      hourlyRateCents: employeeProfiles.hourlyRateCents,
      lastAppUse: sql<Date | null>`(select max(coalesce(t.last_used_at, t.created_at)) from staff_tokens t where t.user_id = ${users.id})`,
      lastClockIn: sql<Date | null>`(select max(e.clock_in) from time_entries e where e.user_id = ${users.id})`,
      allStores: sql<string[]>`(select coalesce(array_agg(l.name order by l.name), '{}') from memberships m join locations l on l.id = m.location_id where m.user_id = ${users.id})`,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .leftJoin(employeeProfiles, eq(employeeProfiles.userId, users.id))
    .where(inArray(memberships.locationId, locationIds));
}

// ---------------------------------------------------------------------------
// Add a team member directly — name + mobile + PIN. No email needed; they sign
// in to the employee app with mobile + PIN. Email can be added later for the
// admin web.
// ---------------------------------------------------------------------------
const memberSchema = z.object({
  name: z.string().trim().min(1),
  phone: z.string().trim().min(7),
  email: z.string().trim().email().optional().or(z.literal("")),
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits").optional().or(z.literal("")),
  role: z.enum(["manager", "shift_lead", "staff"]),
  position: z.string().trim().optional(),
  locationIds: z.array(z.string()).min(1),
  hourlyRate: z.coerce.number().min(0).optional(),
});

export async function addTeamMember(formData: FormData) {
  const viewer = await requireViewer();
  const d = memberSchema.parse({
    name: formData.get("name"),
    phone: formData.get("phone"),
    email: formData.get("email") || "",
    pin: formData.get("pin") || "",
    role: formData.get("role"),
    position: formData.get("position") || undefined,
    locationIds: formData.getAll("locationIds").map(String),
    hourlyRate: formData.get("hourlyRate") || undefined,
  });
  d.locationIds.forEach((id) => assertManage(viewer, id));
  if (!canSeePay(viewer, d.locationIds[0])) d.hourlyRate = undefined;
  const { normalizePhone } = await import("@/lib/orders");
  const phone = normalizePhone(d.phone);
  const email = d.email ? d.email.toLowerCase() : null;

  const existing = await db.query.users.findFirst({ where: (u, { or, eq }) => (email ? or(eq(u.phone, phone), eq(u.email, email)) : eq(u.phone, phone)) });
  if (existing) throw new Error(`${existing.name ?? "Someone"} already has this ${existing.phone === phone ? "mobile number" : "email"}. Add them to the store from their row instead.`);

  const [loc] = await db.select().from(locations).where(eq(locations.id, d.locationIds[0]));
  // Blank PIN → a random one, shown once on the Team page (never last-4-of-mobile: anyone with the number could sign in).
  const pin = d.pin || String(crypto.randomInt(0, 10000)).padStart(4, "0");
  const [user] = await db.insert(users).values({ name: d.name, phone, email, emailVerified: email ? new Date() : null, pinHash: await bcrypt.hash(pin, 10) }).returning();
  await db.insert(memberships).values(d.locationIds.map((locationId) => ({ userId: user.id, role: d.role, locationId })));
  await db.insert(employeeProfiles).values({ userId: user.id, organizationId: loc.organizationId, position: d.position ?? null, hourlyRateCents: d.hourlyRate != null ? Math.round(d.hourlyRate * 100) : null, startDate: new Date() });
  await assignEmployeeNumber(user.id, loc.organizationId);
  await db.insert(auditLog).values({ actorId: viewer.id, locationId: d.locationIds[0], entity: "user", entityId: user.id, action: "create", diff: { role: d.role, via: "phone+pin" } });
  revalidatePath("/staff");
  revalidatePath("/team");
  redirect(`/staff?location=${d.locationIds[0]}&added=${encodeURIComponent(user.name ?? "")}&pin=${pin}`);
}

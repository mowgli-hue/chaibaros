"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, memberships, shiftSwaps, shifts } from "@/db/schema";
import { assertManage, requireViewer } from "@/lib/access";
import { sendPushToUsers } from "@/lib/push";

/** Staff: offer one of my published shifts to the team. */
export async function offerSwap(formData: FormData) {
  const viewer = await requireViewer();
  const shiftId = String(formData.get("shiftId"));
  const reason = String(formData.get("reason") ?? "").trim();
  const s = await db.query.shifts.findFirst({ where: (t, { eq }) => eq(t.id, shiftId) });
  if (!s || s.userId !== viewer.id || s.status !== "published") throw new Error("Only your own published shifts");
  if (s.startsAt.getTime() - Date.now() < 2 * 3600000) throw new Error("Too close to the shift — call your manager");
  const open = await db.query.shiftSwaps.findFirst({ where: (t, { and, eq, inArray }) => and(eq(t.shiftId, shiftId), inArray(t.status, ["open", "taken"])) });
  if (open) return;
  await db.insert(shiftSwaps).values({ shiftId, fromUserId: viewer.id, reason: reason || null });
  const team = await db.select({ id: memberships.userId }).from(memberships).where(eq(memberships.locationId, s.locationId));
  void sendPushToUsers(team.map((t) => t.id).filter((id) => id !== viewer.id), { title: "Shift up for grabs", body: `${viewer.name ?? "A teammate"} needs cover ${s.startsAt.toLocaleString("en-CA", { weekday: "short", hour: "numeric", minute: "2-digit" })}`, url: "/app/shifts" });
  revalidatePath("/app/shifts");
}

export async function cancelSwap(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("swapId"));
  await db.update(shiftSwaps).set({ status: "cancelled" }).where(and(eq(shiftSwaps.id, id), eq(shiftSwaps.fromUserId, viewer.id), inArray(shiftSwaps.status, ["open", "taken"])));
  revalidatePath("/app/shifts");
}

/** Teammate: I'll take it (pending manager approval). */
export async function takeSwap(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("swapId"));
  const sw = await db.query.shiftSwaps.findFirst({ where: (t, { eq }) => eq(t.id, id), with: { shift: true } });
  if (!sw || sw.status !== "open" || sw.fromUserId === viewer.id) throw new Error("Not available");
  if (!viewer.locations.some((l) => l.id === sw.shift.locationId)) throw new Error("Not your store");
  await db.update(shiftSwaps).set({ toUserId: viewer.id, status: "taken" }).where(eq(shiftSwaps.id, id));
  const mgrs = await db.select({ id: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.locationId, sw.shift.locationId));
  void sendPushToUsers(mgrs.filter((m) => m.role === "manager").map((m) => m.id), { title: "Swap needs approval", body: `${viewer.name} will cover a shift — approve in Schedule`, url: `/schedule?location=${sw.shift.locationId}` });
  revalidatePath("/app/shifts");
  revalidatePath("/schedule");
}

/** Manager: approve → reassign the shift; deny → reopen the offer. */
export async function decideSwap(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("swapId"));
  const decision = String(formData.get("decision")) as "approved" | "denied";
  const sw = await db.query.shiftSwaps.findFirst({ where: (t, { eq }) => eq(t.id, id), with: { shift: true } });
  if (!sw) return;
  assertManage(viewer, sw.shift.locationId);
  await db.transaction(async (tx) => {
    if (decision === "approved" && sw.toUserId) {
      await tx.update(shifts).set({ userId: sw.toUserId }).where(eq(shifts.id, sw.shiftId));
      await tx.update(shiftSwaps).set({ status: "approved", decidedBy: viewer.id, decidedAt: new Date() }).where(eq(shiftSwaps.id, id));
    } else {
      await tx.update(shiftSwaps).set({ status: decision === "denied" ? "denied" : "open", toUserId: decision === "denied" ? sw.toUserId : null, decidedBy: viewer.id, decidedAt: new Date() }).where(eq(shiftSwaps.id, id));
    }
    await tx.insert(auditLog).values({ actorId: viewer.id, locationId: sw.shift.locationId, entity: "shift_swap", entityId: id, action: decision });
  });
  void sendPushToUsers([sw.fromUserId, sw.toUserId].filter((x): x is string => Boolean(x)), { title: decision === "approved" ? "Swap approved" : "Swap not approved", body: decision === "approved" ? "The shift has moved." : "Please talk to your manager.", url: "/app/shifts" });
  revalidatePath("/app/shifts");
  revalidatePath("/schedule");
}

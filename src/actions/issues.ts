"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { issues } from "@/db/schema";
import { assertManage, requireViewer } from "@/lib/access";
import { sendPushToUsers } from "@/lib/push";

async function load(id: string) {
  const row = await db.query.issues.findFirst({ where: eq(issues.id, id), with: { location: true } });
  if (!row) throw new Error("Problem not found");
  return row;
}

/** Manager takes it: status → in_progress, assigned to them. */
export async function takeIssue(formData: FormData) {
  const viewer = await requireViewer();
  const row = await load(String(formData.get("id")));
  assertManage(viewer, row.locationId);
  await db.update(issues).set({ status: "in_progress", assignedTo: viewer.id, updatedAt: new Date() }).where(eq(issues.id, row.id));
  await sendPushToUsers([row.reportedBy], { title: `${row.location.name}: being handled`, body: `${viewer.name ?? "A manager"} is on "${row.title}".`, url: "/app/report", tag: `issue:${row.id}` });
  revalidatePath("/issues");
  revalidatePath("/app/report");
}

export async function resolveIssue(formData: FormData) {
  const viewer = await requireViewer();
  const row = await load(String(formData.get("id")));
  assertManage(viewer, row.locationId);
  const note = String(formData.get("note") ?? "").trim() || null;
  await db.update(issues).set({ status: "resolved", resolvedBy: viewer.id, resolvedAt: new Date(), resolutionNote: note, updatedAt: new Date() }).where(eq(issues.id, row.id));
  await sendPushToUsers([row.reportedBy], { title: `${row.location.name}: resolved`, body: `"${row.title}"${note ? ` — ${note}` : ""}`, url: "/app/report", tag: `issue:${row.id}` });
  revalidatePath("/issues");
  revalidatePath("/app/report");
}

export async function reopenIssue(formData: FormData) {
  const viewer = await requireViewer();
  const row = await load(String(formData.get("id")));
  assertManage(viewer, row.locationId);
  await db.update(issues).set({ status: "open", resolvedAt: null, resolvedBy: null, updatedAt: new Date() }).where(eq(issues.id, row.id));
  revalidatePath("/issues");
}

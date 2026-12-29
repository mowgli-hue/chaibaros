"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { actionItems } from "@/db/schema";
import { requireViewer } from "@/lib/access";
import { fetchNewMail, mailConfigured } from "@/lib/mail-ingest";
import { triagePending, resetTriage } from "@/lib/triage";

async function owner() {
  const viewer = await requireViewer();
  if (!viewer.isOwner && !viewer.isFranchisor && !viewer.locations.some((l) => l.role === "manager")) throw new Error("Managers and owners only");
  return viewer;
}

export async function markActionDone(formData: FormData) {
  const viewer = await owner();
  await db.update(actionItems).set({ status: "done", resolvedAt: new Date(), resolvedBy: viewer.id }).where(eq(actionItems.id, String(formData.get("id"))));
  revalidatePath("/actions");
}
export async function snoozeAction(formData: FormData) {
  await owner();
  const days = Number(formData.get("days") ?? 3);
  await db.update(actionItems).set({ status: "snoozed", snoozedUntil: new Date(Date.now() + days * 86400e3) }).where(eq(actionItems.id, String(formData.get("id"))));
  revalidatePath("/actions");
}
export async function dismissAction(formData: FormData) {
  const viewer = await owner();
  await db.update(actionItems).set({ status: "dismissed", resolvedAt: new Date(), resolvedBy: viewer.id }).where(eq(actionItems.id, String(formData.get("id"))));
  revalidatePath("/actions");
}
export async function reopenAction(formData: FormData) {
  await owner();
  await db.update(actionItems).set({ status: "open", resolvedAt: null, snoozedUntil: null }).where(eq(actionItems.id, String(formData.get("id"))));
  revalidatePath("/actions");
}

/** Pull new mail and triage it now (otherwise this runs on the scheduler). */
export async function refreshActions() {
  await owner();
  let msg = "";
  if (mailConfigured()) {
    try { const r = await fetchNewMail({ max: 300 }); msg += `Fetched ${r.stored} new messages. `; } catch (e) { msg += `Mail: ${e instanceof Error ? e.message : String(e)}. `; }
  }
  let total = 0, created = 0, mode = "rules", err: string | undefined;
  for (let i = 0; i < 12; i++) { const t = await triagePending(25); total += t.triaged; created += t.actionsCreated; mode = t.mode; err = t.error ?? err; if (t.triaged < 25) break; }
  msg += `Read ${total} messages (${mode}), ${created} new actions.` + (err ? ` Model error: ${err}` : "");
  revalidatePath("/actions");
  redirect("/actions?msg=" + encodeURIComponent(msg));
}

/** Owner-only: throw away open actions and re-read everything with the current rules/model. */
export async function rebuildActions() {
  const viewer = await requireViewer();
  if (!viewer.isOwner && !viewer.isFranchisor) throw new Error("Owner only");
  await resetTriage();
  redirect("/actions?msg=" + encodeURIComponent("Rebuilding — actions refill over the next few minutes as messages are re-read."));
}

/** A task typed by a manager or the owner: shows on the board like everything else. */
export async function addTask(formData: FormData) {
  const viewer = await owner();
  const title = String(formData.get("title") ?? "").trim();
  if (!title) return;
  const urgency = ["now", "week", "fyi"].includes(String(formData.get("urgency"))) ? String(formData.get("urgency")) : "week";
  const locationId = String(formData.get("locationId") ?? "") || null;
  const dueDate = String(formData.get("dueDate") ?? "") || null;
  const detail = String(formData.get("detail") ?? "").trim() || null;
  const kind = String(formData.get("kind") ?? "task");
  const { randomUUID } = await import("node:crypto");
  await db.insert(actionItems).values({ dedupeKey: `manual:${randomUUID()}`, kind: ["task", "kitchen", "bill", "legal"].includes(kind) ? kind : "task", urgency, title: title.slice(0, 200), detail, dueDate, locationId, suggestedAction: null, resolvedBy: null });
  revalidatePath("/actions");
  redirect(`/actions${locationId ? `?location=${locationId}` : ""}`);
}

export async function regenerateBrief(formData: FormData) {
  const viewer = await owner();
  const { situationBrief } = await import("@/lib/brief");
  const scope = String(formData.get("scope") ?? "owner");
  const ids = scope === "owner" ? viewer.locations.map((l) => l.id) : [scope];
  try { await situationBrief(scope, ids, true); } catch { /* shown as stale */ }
  revalidatePath("/actions");
}

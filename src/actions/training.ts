"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, trainingAssignments, trainingLessons, trainingModules, trainingProgress, trainingQuestions } from "@/db/schema";
import { assertManage, requireViewer } from "@/lib/access";
import { markLessonDone, submitQuiz } from "@/lib/training";
import { sendPushToUsers } from "@/lib/push";

export async function completeLesson(formData: FormData) {
  const viewer = await requireViewer();
  const moduleId = String(formData.get("moduleId"));
  const lessonId = String(formData.get("lessonId"));
  await markLessonDone(viewer.id, moduleId, lessonId);
  revalidatePath(`/app/learn/${moduleId}`);
  revalidatePath("/app/learn");
}

export async function answerQuiz(formData: FormData) {
  const viewer = await requireViewer();
  const moduleId = String(formData.get("moduleId"));
  const answers: Record<string, number> = {};
  for (const [k, v] of formData.entries()) if (k.startsWith("q:")) answers[k.slice(2)] = Number(v);
  const r = await submitQuiz(viewer.id, moduleId, answers);
  revalidatePath(`/app/learn/${moduleId}`);
  revalidatePath("/app/learn");
  redirect(`/app/learn/${moduleId}?score=${r.score}&passed=${r.passed ? 1 : 0}`);
}

function assertBrandEditor(viewer: Awaited<ReturnType<typeof requireViewer>>, brandId: string) {
  if (viewer.brandIds.includes(brandId)) return;
  if (viewer.locations.some((l) => l.brandId === brandId && ["owner", "manager"].includes(l.role)) || (viewer.isOwner && viewer.locations.some((l) => l.brandId === brandId))) return;
  throw new Error("Manager or above");
}

export async function upsertModule(formData: FormData) {
  const viewer = await requireViewer();
  const brandId = String(formData.get("brandId"));
  assertBrandEditor(viewer, brandId);
  const id = String(formData.get("id") ?? "");
  const d = z.object({ title: z.string().min(1), description: z.string().optional(), category: z.string().min(1), passScore: z.coerce.number().int().min(0).max(100), estimatedMinutes: z.coerce.number().int().min(1), sortOrder: z.coerce.number().int().default(0), requiredBeforeFirstShift: z.boolean() })
    .parse({ ...Object.fromEntries(formData), requiredBeforeFirstShift: formData.get("requiredBeforeFirstShift") === "on" });
  const requiredForRoles = formData.getAll("requiredForRoles").map(String);
  const values = { ...d, description: d.description || null, requiredForRoles };
  let moduleId = id;
  if (id) await db.update(trainingModules).set(values).where(eq(trainingModules.id, id));
  else moduleId = (await db.insert(trainingModules).values({ brandId, ...values, createdBy: viewer.id }).returning())[0].id;
  await db.insert(auditLog).values({ actorId: viewer.id, entity: "training_module", entityId: moduleId, action: id ? "update" : "create", diff: values });
  revalidatePath("/training");
  revalidatePath("/app/learn");
}

export async function upsertLesson(formData: FormData) {
  const viewer = await requireViewer();
  const moduleId = String(formData.get("moduleId"));
  const m = await db.query.trainingModules.findFirst({ where: (t, { eq }) => eq(t.id, moduleId) });
  if (!m) return;
  assertBrandEditor(viewer, m.brandId);
  const id = String(formData.get("id") ?? "");
  const d = z.object({ title: z.string().min(1), body: z.string().default(""), videoUrl: z.string().optional(), sortOrder: z.coerce.number().int().default(0) }).parse(Object.fromEntries(formData));
  const values = { title: d.title, body: d.body, videoUrl: d.videoUrl || null, sortOrder: d.sortOrder };
  if (id) await db.update(trainingLessons).set(values).where(eq(trainingLessons.id, id));
  else await db.insert(trainingLessons).values({ moduleId, ...values });
  revalidatePath("/training");
}

export async function deleteLesson(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("id"));
  const l = await db.query.trainingLessons.findFirst({ where: (t, { eq }) => eq(t.id, id), with: { module: true } });
  if (!l) return;
  assertBrandEditor(viewer, l.module.brandId);
  await db.delete(trainingLessons).where(eq(trainingLessons.id, id));
  revalidatePath("/training");
}

/** Questions as text: one per line  `Prompt | option A | option B* | option C` (asterisk marks the correct one; optional `~ explanation`). */
export async function setQuestions(formData: FormData) {
  const viewer = await requireViewer();
  const moduleId = String(formData.get("moduleId"));
  const m = await db.query.trainingModules.findFirst({ where: (t, { eq }) => eq(t.id, moduleId) });
  if (!m) return;
  assertBrandEditor(viewer, m.brandId);
  const lines = String(formData.get("questions") ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const parsed = lines.map((line, i) => {
    const [main, explanation] = line.split("~").map((s) => s.trim());
    const parts = main.split("|").map((s) => s.trim());
    const prompt = parts[0];
    const opts = parts.slice(1);
    let correctIndex = Math.max(0, opts.findIndex((o) => o.endsWith("*")));
    const options = opts.map((o) => o.replace(/\*$/, "").trim());
    if (correctIndex < 0) correctIndex = 0;
    return { moduleId, prompt, options, correctIndex, explanation: explanation || null, sortOrder: i };
  }).filter((q) => q.prompt && q.options.length >= 2);
  await db.transaction(async (tx) => {
    await tx.delete(trainingQuestions).where(eq(trainingQuestions.moduleId, moduleId));
    if (parsed.length) await tx.insert(trainingQuestions).values(parsed);
  });
  revalidatePath("/training");
}

export async function assignModule(formData: FormData) {
  const viewer = await requireViewer();
  const moduleId = String(formData.get("moduleId"));
  const locationId = String(formData.get("locationId"));
  assertManage(viewer, locationId);
  const userIds = formData.getAll("userIds").map(String);
  const dueAt = formData.get("dueAt") ? new Date(String(formData.get("dueAt"))) : null;
  if (!userIds.length) return;
  await db.insert(trainingAssignments).values(userIds.map((userId) => ({ moduleId, userId, assignedBy: viewer.id, dueAt }))).onConflictDoNothing();
  const m = await db.query.trainingModules.findFirst({ where: (t, { eq }) => eq(t.id, moduleId) });
  void sendPushToUsers(userIds, { title: "New training assigned", body: `${m?.title ?? "A module"}${dueAt ? ` · due ${dueAt.toLocaleDateString("en-CA")}` : ""}`, url: `/app/learn/${moduleId}` });
  revalidatePath("/training");
}

export async function signOff(formData: FormData) {
  const viewer = await requireViewer();
  const moduleId = String(formData.get("moduleId"));
  const userId = String(formData.get("userId"));
  const locationId = String(formData.get("locationId"));
  assertManage(viewer, locationId);
  await db
    .insert(trainingProgress)
    .values({ userId, moduleId, status: "passed", signedOffBy: viewer.id, signedOffAt: new Date(), completedAt: new Date(), startedAt: new Date() })
    .onConflictDoUpdate({ target: [trainingProgress.userId, trainingProgress.moduleId], set: { status: "passed", signedOffBy: viewer.id, signedOffAt: new Date(), completedAt: new Date() } });
  await db.insert(auditLog).values({ actorId: viewer.id, locationId, entity: "training_progress", entityId: `${userId}:${moduleId}`, action: "sign_off" });
  revalidatePath("/training");
  void and;
}

import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { trainingAssignments, trainingModules, trainingProgress, trainingQuestions } from "@/db/schema";
import type { Viewer } from "./access";

/** Modules relevant to this person: required for their role, assigned to them, or any active module in their brand (optional). */
export async function modulesFor(viewer: Viewer) {
  const brandIds = [...new Set(viewer.locations.map((l) => l.brandId))];
  if (!brandIds.length) return [];
  const roles = new Set(viewer.locations.map((l) => l.role as string));
  const mods = await db.query.trainingModules.findMany({ where: (m, { and, inArray, eq }) => and(inArray(m.brandId, brandIds), eq(m.active, true)), with: { lessons: true, questions: true }, orderBy: (m, { asc }) => [asc(m.sortOrder), asc(m.title)] });
  const prog = await db.select().from(trainingProgress).where(eq(trainingProgress.userId, viewer.id));
  const assigned = await db.select().from(trainingAssignments).where(eq(trainingAssignments.userId, viewer.id));
  return mods.map((m) => {
    const p = prog.find((x) => x.moduleId === m.id);
    const a = assigned.find((x) => x.moduleId === m.id);
    const required = m.requiredForRoles.length === 0 || m.requiredForRoles.some((r) => roles.has(r)) || Boolean(a);
    return { ...m, progress: p ?? null, assignment: a ?? null, required, status: p?.status ?? "not_started", lessonsDoneCount: p?.lessonsDone.length ?? 0 };
  });
}

export async function markLessonDone(userId: string, moduleId: string, lessonId: string) {
  const [p] = await db.select().from(trainingProgress).where(and(eq(trainingProgress.userId, userId), eq(trainingProgress.moduleId, moduleId)));
  const done = new Set(p?.lessonsDone ?? []);
  done.add(lessonId);
  await db
    .insert(trainingProgress)
    .values({ userId, moduleId, status: "in_progress", lessonsDone: [...done], startedAt: new Date() })
    .onConflictDoUpdate({ target: [trainingProgress.userId, trainingProgress.moduleId], set: { lessonsDone: [...done], status: p?.status === "passed" ? "passed" : "in_progress", startedAt: p?.startedAt ?? new Date() } });
}

/** Grade a quiz attempt. answers: {questionId: optionIndex}. */
export async function submitQuiz(userId: string, moduleId: string, answers: Record<string, number>) {
  const [m] = await db.select().from(trainingModules).where(eq(trainingModules.id, moduleId));
  const qs = await db.select().from(trainingQuestions).where(eq(trainingQuestions.moduleId, moduleId));
  if (!m) throw new Error("Module not found");
  const total = qs.length;
  const correct = qs.filter((q) => answers[q.id] === q.correctIndex).length;
  const score = total ? Math.round((correct / total) * 100) : 100;
  const passed = score >= m.passScore;
  const [p] = await db.select().from(trainingProgress).where(and(eq(trainingProgress.userId, userId), eq(trainingProgress.moduleId, moduleId)));
  const best = Math.max(p?.bestScore ?? 0, score);
  await db
    .insert(trainingProgress)
    .values({ userId, moduleId, status: passed ? "passed" : "failed", bestScore: best, attempts: 1, startedAt: new Date(), completedAt: passed ? new Date() : null })
    .onConflictDoUpdate({ target: [trainingProgress.userId, trainingProgress.moduleId], set: { status: passed || p?.status === "passed" ? "passed" : "failed", bestScore: best, attempts: (p?.attempts ?? 0) + 1, completedAt: passed ? new Date() : p?.completedAt ?? null } });
  return { score, passed, correct, total, results: qs.map((q) => ({ id: q.id, correct: answers[q.id] === q.correctIndex, correctIndex: q.correctIndex, explanation: q.explanation })) };
}

/** Completion matrix for managers: users × modules in a set of locations. */
export async function completionMatrix(brandId: string, userIds: string[]) {
  const mods = await db.select().from(trainingModules).where(and(eq(trainingModules.brandId, brandId), eq(trainingModules.active, true)));
  const prog = userIds.length ? await db.select().from(trainingProgress).where(and(inArray(trainingProgress.userId, userIds), inArray(trainingProgress.moduleId, mods.map((m) => m.id).concat("-")))) : [];
  return { modules: mods, progress: prog };
}

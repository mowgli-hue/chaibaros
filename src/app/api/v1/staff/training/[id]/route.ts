import { z } from "zod";
import { json } from "@/lib/api-auth";
import { authenticateStaff } from "@/lib/staff-auth";
import { markLessonDone, submitQuiz } from "@/lib/training";
export const dynamic = "force-dynamic";

/** POST /api/v1/staff/training/:id {lesson_done: lessonId} | {answers: {questionId: optionIndex}} */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const raw = await req.text();
  const a = await authenticateStaff(req, raw);
  if (a instanceof Response) return a;
  const { id } = await ctx.params;
  const p = z.object({ lesson_done: z.string().optional(), answers: z.record(z.string(), z.number().int()).optional() }).safeParse(JSON.parse(raw || "{}"));
  if (!p.success) return json({ error: "validation", issues: p.error.issues }, 422);
  if (p.data.lesson_done) { await markLessonDone(a.viewer.id, id, p.data.lesson_done); return json({ ok: true }); }
  if (p.data.answers) { const r = await submitQuiz(a.viewer.id, id, p.data.answers); return json(r); }
  return json({ error: "nothing to do" }, 400);
}

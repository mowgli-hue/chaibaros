import { json } from "@/lib/api-auth";
import { authenticateStaff } from "@/lib/staff-auth";
import { modulesFor } from "@/lib/training";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const a = await authenticateStaff(req, "");
  if (a instanceof Response) return a;
  const mods = await modulesFor(a.viewer);
  return json({ modules: mods.map((m) => ({ id: m.id, title: m.title, description: m.description, category: m.category, minutes: m.estimatedMinutes, pass_score: m.passScore, required: m.required, before_first_shift: m.requiredBeforeFirstShift, due_at: m.assignment?.dueAt ?? null, status: m.status, best_score: m.progress?.bestScore ?? null, lessons_done: m.progress?.lessonsDone ?? [], lessons: [...m.lessons].sort((x, y) => x.sortOrder - y.sortOrder).map((l) => ({ id: l.id, title: l.title, body: l.body, video_url: l.videoUrl })), questions: [...m.questions].sort((x, y) => x.sortOrder - y.sortOrder).map((q) => ({ id: q.id, prompt: q.prompt, options: q.options })) })) });
}

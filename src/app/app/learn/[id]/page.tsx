import Link from "next/link";
import { notFound } from "next/navigation";
import { requireViewer } from "@/lib/access";
import { AppShell, Card } from "@/components/app/shell";
import { Badge } from "@/components/shell";
import { modulesFor } from "@/lib/training";
import { answerQuiz, completeLesson } from "@/actions/training";

function embed(url: string) {
  const yt = url.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{6,})/);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}`;
  const drive = url.match(/drive\.google\.com\/file\/d\/([\w-]+)/);
  if (drive) return `https://drive.google.com/file/d/${drive[1]}/preview`;
  return null;
}

export default async function ModulePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ score?: string; passed?: string; lesson?: string }> }) {
  const viewer = await requireViewer();
  const { id } = await params;
  const sp = await searchParams;
  const m = (await modulesFor(viewer)).find((x) => x.id === id);
  if (!m) notFound();
  const lessons = [...m.lessons].sort((a, b) => a.sortOrder - b.sortOrder);
  const done = new Set(m.progress?.lessonsDone ?? []);
  const current = sp.lesson ? lessons.find((l) => l.id === sp.lesson) : lessons.find((l) => !done.has(l.id)) ?? lessons[0];
  const allLessonsDone = lessons.every((l) => done.has(l.id));
  const questions = [...m.questions].sort((a, b) => a.sortOrder - b.sortOrder);

  return (
    <AppShell viewer={viewer} active="/app/learn" title={m.title} right={<Link href="/app/learn" className="text-sm opacity-80">← Back</Link>}>
      {sp.score != null && (
        <div className={`card !p-3 ${sp.passed === "1" ? "!bg-green-50 !border-green-200" : "!bg-red-50 !border-red-200"}`}>
          <b>{sp.passed === "1" ? "Passed" : "Not yet"} — {sp.score}%</b> {sp.passed === "1" ? "Nice work. This module is complete." : `You need ${m.passScore}%. Re-read the lessons and try again.`}
        </div>
      )}
      {m.description && <p className="text-sm text-[#5b3a1e]">{m.description}</p>}
      <div className="flex gap-1 overflow-x-auto pb-1">
        {lessons.map((l, i) => <Link key={l.id} href={`/app/learn/${id}?lesson=${l.id}`} className={`shrink-0 rounded-full px-3 py-1 text-xs border ${current?.id === l.id ? "bg-[var(--chai)] text-white border-[var(--chai)]" : done.has(l.id) ? "bg-green-100 border-green-200 text-green-800" : "bg-white border-[var(--line)]"}`}>{i + 1}. {l.title}</Link>)}
        {questions.length > 0 && <Link href={`/app/learn/${id}?lesson=quiz`} className={`shrink-0 rounded-full px-3 py-1 text-xs border ${sp.lesson === "quiz" ? "bg-[var(--chai)] text-white border-[var(--chai)]" : "bg-white border-[var(--line)]"}`}>Quiz</Link>}
      </div>

      {sp.lesson !== "quiz" && current && (
        <Card title={current.title}>
          {current.videoUrl && (embed(current.videoUrl) ? <iframe src={embed(current.videoUrl)!} className="w-full aspect-video rounded-lg mb-3" allow="autoplay; encrypted-media" allowFullScreen /> : <a href={current.videoUrl} target="_blank" className="btn-secondary mb-3">Watch video</a>)}
          <div className="prose prose-sm max-w-none whitespace-pre-wrap text-sm leading-relaxed">{current.body}</div>
          {!done.has(current.id) ? (
            <form action={completeLesson} className="mt-4"><input type="hidden" name="moduleId" value={id} /><input type="hidden" name="lessonId" value={current.id} /><button className="btn-primary w-full">I&apos;ve read this ✓</button></form>
          ) : <div className="mt-4"><Badge tone="good">done</Badge></div>}
        </Card>
      )}

      {(sp.lesson === "quiz" || (allLessonsDone && lessons.length > 0 && !current)) && questions.length > 0 && (
        <Card title={`Quiz · pass mark ${m.passScore}%`}>
          {!allLessonsDone && <p className="text-xs text-amber-800 mb-2">Finish all lessons first — you can still try.</p>}
          <form action={answerQuiz} className="space-y-4">
            <input type="hidden" name="moduleId" value={id} />
            {questions.map((q, i) => (
              <fieldset key={q.id} className="space-y-1">
                <legend className="text-sm font-medium">{i + 1}. {q.prompt}</legend>
                {q.options.map((o, oi) => <label key={oi} className="flex items-center gap-2 text-sm p-2 rounded-lg border border-[var(--line)] bg-white"><input type="radio" name={`q:${q.id}`} value={oi} required />{o}</label>)}
              </fieldset>
            ))}
            <button className="btn-primary w-full">Submit answers</button>
          </form>
        </Card>
      )}
      {questions.length === 0 && allLessonsDone && m.status !== "passed" && (
        <Card><p className="text-sm">All lessons done. {m.progress?.signedOffAt ? "Signed off." : "A manager will sign this off after watching you do it."}</p></Card>
      )}
    </AppShell>
  );
}

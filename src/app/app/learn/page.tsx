import Link from "next/link";
import { requireViewer } from "@/lib/access";
import { AppShell } from "@/components/app/shell";
import { Badge } from "@/components/shell";
import { modulesFor } from "@/lib/training";

export default async function LearnPage() {
  const viewer = await requireViewer();
  const mods = await modulesFor(viewer);
  const due = mods.filter((m) => m.required && m.status !== "passed");
  const done = mods.filter((m) => m.status === "passed");
  const optional = mods.filter((m) => !m.required && m.status !== "passed");
  return (
    <AppShell viewer={viewer} active="/app/learn" title="Training">
      {mods.length === 0 && <p className="text-sm text-[#7a6a5c]">No training published yet.</p>}
      <Section title={`To do · ${due.length}`} list={due} />
      <Section title="Optional" list={optional} />
      <Section title={`Completed · ${done.length}`} list={done} />
    </AppShell>
  );
}

type Mods = Awaited<ReturnType<typeof modulesFor>>;
function Section({ title, list }: { title: string; list: Mods }) {
  return list.length === 0 ? null : (
    <section>
      <h2 className="text-xs uppercase tracking-wide text-[#7a6a5c] mb-2">{title}</h2>
      <ul className="space-y-2">
        {list.map((m) => {
          const pct = m.lessons.length ? Math.round((m.lessonsDoneCount / m.lessons.length) * 100) : 0;
          return (
            <li key={m.id}>
              <Link href={`/app/learn/${m.id}`} className="card !p-3 block">
                <div className="flex items-start justify-between gap-2">
                  <div><div className="font-semibold">{m.title}</div><div className="text-xs text-[#7a6a5c]">{m.category} · {m.estimatedMinutes} min · {m.lessons.length} lessons{m.questions.length ? ` · ${m.questions.length}-question quiz` : ""}</div></div>
                  {m.status === "passed" ? <Badge tone="good">done{m.progress?.bestScore != null ? ` ${m.progress.bestScore}%` : ""}</Badge> : m.status === "failed" ? <Badge tone="bad">retry</Badge> : m.assignment?.dueAt ? <Badge tone="warn">due {m.assignment.dueAt.toLocaleDateString("en-CA")}</Badge> : m.requiredBeforeFirstShift ? <Badge tone="warn">before 1st shift</Badge> : null}
                </div>
                {m.status !== "passed" && <div className="mt-2 h-1.5 rounded bg-[#eee6dc]"><div className="h-1.5 rounded bg-[var(--chai)]" style={{ width: `${pct}%` }} /></div>}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

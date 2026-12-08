import { redirect } from "next/navigation";
import { eq, inArray } from "drizzle-orm";
import { requireViewer, pickLocation, canManage } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { db } from "@/db";
import { memberships, users } from "@/db/schema";
import { completionMatrix } from "@/lib/training";
import { assignModule, deleteLesson, setQuestions, signOff, upsertLesson, upsertModule } from "@/actions/training";

const ROLES = ["staff", "shift_lead", "manager"];
const CATS = ["Onboarding", "Chai", "Food safety", "Service", "POS & apps", "Cleaning"];

export default async function TrainingAdmin({ searchParams }: { searchParams: Promise<{ location?: string; module?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const active = pickLocation(viewer, sp.location);
  if (!active || !canManage(viewer, active.id)) redirect("/dashboard");
  const brandId = active.brandId;
  const mods = await db.query.trainingModules.findMany({ where: (m, { eq }) => eq(m.brandId, brandId), with: { lessons: true, questions: true }, orderBy: (m, { asc }) => [asc(m.sortOrder), asc(m.title)] });
  const editing = sp.module ? mods.find((m) => m.id === sp.module) : undefined;
  const managed = viewer.locations.filter((l) => canManage(viewer, l.id) && l.brandId === brandId);
  const team = await db.selectDistinct({ id: users.id, name: users.name, locationId: memberships.locationId, role: memberships.role }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(inArray(memberships.locationId, managed.map((l) => l.id).concat("-")));
  const people = [...new Map(team.map((t) => [t.id, t])).values()].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  const matrixRaw = await completionMatrix(brandId, people.map((p) => p.id));
  const matrix = { ...matrixRaw, modules: matrixRaw.modules.map((m) => ({ ...m, lessons: mods.find((x) => x.id === m.id)?.lessons ?? [], questions: mods.find((x) => x.id === m.id)?.questions ?? [] })) };
  const status = (uid: string, mid: string) => matrix.progress.find((p) => p.userId === uid && p.moduleId === mid);

  return (
    <Shell viewer={viewer} locationId={active.id}>
      <PageTitle title="Training" subtitle="Build lessons and quizzes once for the brand; assign them; see who has finished. Staff do them in the Chai Bar Team app." />

      <div className="card overflow-x-auto mb-4">
        <h2 className="font-semibold mb-2">Completion · {people.length} people × {matrix.modules.length} modules</h2>
        <table className="table">
          <thead><tr><th>Person</th>{matrix.modules.map((m) => <th key={m.id} className="!text-[10px] max-w-28">{m.title}</th>)}</tr></thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.id}>
                <td className="font-medium whitespace-nowrap">{p.name}<div className="text-xs text-[#7a6a5c]">{p.role.replace("_", " ")}</div></td>
                {matrix.modules.map((m) => {
                  const s = status(p.id, m.id);
                  const req = m.requiredForRoles.length === 0 || m.requiredForRoles.includes(p.role);
                  return (
                    <td key={m.id}>
                      {s?.status === "passed" ? <Badge tone="good">✓{s.bestScore != null ? ` ${s.bestScore}%` : ""}</Badge> : s?.status === "failed" ? <Badge tone="bad">{s.bestScore}%</Badge> : s?.status === "in_progress" ? <Badge tone="info">{s.lessonsDone.length}/{m.lessons.length}</Badge> : req ? <Badge tone="warn">to do</Badge> : <span className="text-[#b5a898]">—</span>}
                      {s?.status !== "passed" && m.questions.length === 0 && (
                        <form action={signOff} className="inline ml-1"><input type="hidden" name="moduleId" value={m.id} /><input type="hidden" name="userId" value={p.id} /><input type="hidden" name="locationId" value={p.locationId ?? active.id} /><button className="btn-secondary btn-sm !px-1 !py-0" title="Sign off (hands-on)">sign off</button></form>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <form action={upsertModule} className="card space-y-3">
          <h2 className="font-semibold">{editing ? `Edit module` : "New module"}</h2>
          <input type="hidden" name="brandId" value={brandId} />
          {editing && <input type="hidden" name="id" value={editing.id} />}
          <div><label className="label">Title</label><input name="title" className="input" defaultValue={editing?.title ?? ""} required /></div>
          <div><label className="label">Description</label><input name="description" className="input" defaultValue={editing?.description ?? ""} /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label">Category</label><select name="category" className="input" defaultValue={editing?.category ?? "Onboarding"}>{CATS.map((c) => <option key={c}>{c}</option>)}</select></div>
            <div><label className="label">Minutes</label><input name="estimatedMinutes" type="number" className="input" defaultValue={editing?.estimatedMinutes ?? 10} /></div>
            <div><label className="label">Pass mark %</label><input name="passScore" type="number" className="input" defaultValue={editing?.passScore ?? 80} /></div>
            <div><label className="label">Order</label><input name="sortOrder" type="number" className="input" defaultValue={editing?.sortOrder ?? mods.length} /></div>
          </div>
          <div><label className="label">Required for (none = everyone)</label><div className="flex gap-3 text-sm">{ROLES.map((r) => <label key={r} className="flex items-center gap-1"><input type="checkbox" name="requiredForRoles" value={r} defaultChecked={editing?.requiredForRoles.includes(r)} />{r.replace("_", " ")}</label>)}</div></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="requiredBeforeFirstShift" defaultChecked={editing?.requiredBeforeFirstShift} /> Must finish before first shift</label>
          <button className="btn-primary w-full">{editing ? "Save" : "Create module"}</button>
          {editing && <a className="btn-secondary w-full" href={`/training?location=${active.id}`}>Done editing</a>}
        </form>

        <div className="card space-y-3">
          <h2 className="font-semibold">Modules</h2>
          <ul className="text-sm divide-y divide-[var(--line)]">
            {mods.map((m) => (
              <li key={m.id} className="py-2 flex items-center justify-between gap-2">
                <span><b>{m.title}</b> <span className="text-xs text-[#7a6a5c]">{m.category} · {m.lessons.length} lessons · {m.questions.length} Qs{m.requiredBeforeFirstShift ? " · before 1st shift" : ""}</span>{!m.active && <Badge>inactive</Badge>}</span>
                <a className="btn-secondary btn-sm" href={`/training?location=${active.id}&module=${m.id}`}>Edit</a>
              </li>
            ))}
            {mods.length === 0 && <li className="text-[#7a6a5c]">No modules yet.</li>}
          </ul>
          {editing && (
            <form action={assignModule} className="border-t border-[var(--line)] pt-3 space-y-2">
              <h3 className="font-semibold text-sm">Assign “{editing.title}”</h3>
              <input type="hidden" name="moduleId" value={editing.id} /><input type="hidden" name="locationId" value={active.id} />
              <div className="max-h-40 overflow-y-auto text-sm space-y-1">{people.map((p) => <label key={p.id} className="flex items-center gap-2"><input type="checkbox" name="userIds" value={p.id} />{p.name}</label>)}</div>
              <div><label className="label">Due</label><input name="dueAt" type="date" className="input" /></div>
              <button className="btn-secondary w-full">Assign + notify</button>
            </form>
          )}
        </div>

        {editing && (
          <div className="space-y-4">
            <div className="card space-y-3">
              <h2 className="font-semibold">Lessons · {editing.title}</h2>
              <ul className="text-sm space-y-2">
                {[...editing.lessons].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => (
                  <li key={l.id} className="border border-[var(--line)] rounded-lg p-2">
                    <form action={upsertLesson} className="space-y-1">
                      <input type="hidden" name="moduleId" value={editing.id} /><input type="hidden" name="id" value={l.id} />
                      <div className="flex gap-2"><input name="title" className="input" defaultValue={l.title} /><input name="sortOrder" type="number" className="input !w-16" defaultValue={l.sortOrder} /></div>
                      <input name="videoUrl" className="input !text-xs" defaultValue={l.videoUrl ?? ""} placeholder="Video URL (YouTube / Drive)" />
                      <textarea name="body" rows={4} className="input !text-xs" defaultValue={l.body} />
                      <div className="flex gap-2"><button className="btn-secondary btn-sm">Save</button></div>
                    </form>
                    <form action={deleteLesson} className="mt-1"><input type="hidden" name="id" value={l.id} /><button className="text-xs text-red-700">delete lesson</button></form>
                  </li>
                ))}
              </ul>
              <form action={upsertLesson} className="space-y-1 border-t border-[var(--line)] pt-2">
                <input type="hidden" name="moduleId" value={editing.id} />
                <input name="title" className="input" placeholder="New lesson title" required />
                <input name="videoUrl" className="input !text-xs" placeholder="Video URL (optional)" />
                <textarea name="body" rows={4} className="input !text-xs" placeholder="Lesson text — steps, do's and don'ts, photos as links" />
                <input type="hidden" name="sortOrder" value={editing.lessons.length} />
                <button className="btn-secondary btn-sm">Add lesson</button>
              </form>
            </div>
            <form action={setQuestions} className="card space-y-2">
              <h2 className="font-semibold">Quiz</h2>
              <p className="text-xs text-[#7a6a5c]">One question per line: <code>Question | option A | option B* | option C ~ explanation</code> (asterisk = correct).</p>
              <input type="hidden" name="moduleId" value={editing.id} />
              <textarea name="questions" rows={8} className="input !text-xs font-mono" defaultValue={[...editing.questions].sort((a, b) => a.sortOrder - b.sortOrder).map((q) => `${q.prompt} | ${q.options.map((o, i) => (i === q.correctIndex ? `${o}*` : o)).join(" | ")}${q.explanation ? ` ~ ${q.explanation}` : ""}`).join("\n")} />
              <button className="btn-secondary w-full">Save quiz</button>
            </form>
          </div>
        )}
      </div>
    </Shell>
  );
}

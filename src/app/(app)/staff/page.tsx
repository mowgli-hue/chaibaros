import Link from "next/link";
import { redirect } from "next/navigation";
import { requireViewer, pickLocation, canManage, canSeePay } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { addTeamMember, createInvite, deactivateUser, listStaffForLocations, removeFromLocation, resendInvite, setPin, updateMember } from "@/actions/staff";
import { db } from "@/db";
import { money } from "@/lib/dates";
import { env } from "@/lib/env";

const ROLE_LABEL: Record<string, string> = { franchisor: "Franchisor", owner: "Owner", manager: "Store manager", shift_lead: "Shift manager", staff: "Staff" };
const ROLE_ORDER = ["franchisor", "owner", "manager", "shift_lead", "staff"];

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ location?: string; add?: string; added?: string; pin?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const active = pickLocation(viewer, sp.location);
  if (!active || !canManage(viewer, active.id)) redirect("/dashboard");
  const showPay = canSeePay(viewer, active.id);

  const rows = (await listStaffForLocations([active.id])).sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || (a.name ?? "").localeCompare(b.name ?? ""));
  const pending = await db.query.invites.findMany({
    where: (i, { and, isNull, sql }) => and(isNull(i.acceptedAt), sql`${i.locationIds} @> ${JSON.stringify([active.id])}::jsonb`),
    orderBy: (i, { desc }) => desc(i.createdAt),
  });
  const myManaged = viewer.locations.filter((l) => canManage(viewer, l.id));
  const q = `?location=${active.id}`;
  const appHost = env.appUrl.replace(/^https?:\/\//, "");
  const active_ = rows.filter((r) => r.active);
  const installed = active_.filter((r) => r.lastAppUse).length;
  const weekAgo = Date.now() - 7 * 86400e3;

  const groups = ROLE_ORDER.map((role) => ({ role, people: rows.filter((r) => r.role === role) })).filter((g) => g.people.length);

  return (
    <Shell viewer={viewer} locationId={active.id}>
      <PageTitle
        title={`Team · ${active.name}`}
        subtitle={<>{active_.length} people · {installed} have signed in to the app · staff sign in at <b>{appHost}/app</b> with mobile + PIN</>}
        actions={<Link href={`/staff${q}&add=1`} className="btn-primary btn-sm">Add person</Link>}
      />

      {sp.added && sp.pin && (
        <div className="mb-6 rounded-xl border border-green-200 bg-green-50 px-5 py-4 flex items-center gap-4">
          <div>
            <div className="font-medium">{sp.added} added.</div>
            <div className="text-[13px] text-[#374151]">Their PIN is <span className="font-mono text-[16px] font-semibold tracking-widest">{sp.pin}</span> — tell them in person. It is shown once; use Reset if it is lost.</div>
          </div>
          <Link href={`/staff${q}`} className="ml-auto text-[13px] underline">Dismiss</Link>
        </div>
      )}

      {sp.add && (
        <form action={addTeamMember} className="card mb-6 grid gap-3 md:grid-cols-4 items-end">
          <div className="md:col-span-4 flex items-baseline justify-between"><h2 className="font-semibold">Add person</h2><Link href={`/staff${q}`} className="text-[13px] underline">Cancel</Link></div>
          <div><label className="label">Full name</label><input name="name" className="input" required autoFocus /></div>
          <div><label className="label">Mobile</label><input name="phone" type="tel" className="input" placeholder="604 555 0123" required /></div>
          <div><label className="label">PIN (optional)</label><input name="pin" inputMode="numeric" pattern="\d{4,6}" className="input" placeholder="blank = random, shown once" /></div>
          <div><label className="label">Role</label>
            <select name="role" className="input" defaultValue="staff">
              <option value="staff">Staff</option>
              <option value="shift_lead">Shift manager</option>
              <option value="manager">Store manager</option>
            </select>
          </div>
          <div><label className="label">Position</label><input name="position" className="input" placeholder="Chai · Kitchen · Counter · Tablets" /></div>
          <div><label className="label">Email {showPay ? "" : "(optional)"}</label><input name="email" type="email" className="input" placeholder="managers only" /></div>
          {showPay && <div><label className="label">Hourly rate (CAD)</label><input name="hourlyRate" type="number" step="0.25" className="input" placeholder="17.85" /></div>}
          <div>
            <label className="label">Stores</label>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
              {myManaged.map((l) => (
                <label key={l.id} className="flex items-center gap-1.5"><input type="checkbox" name="locationIds" value={l.id} defaultChecked={l.id === active.id} /> {l.name}</label>
              ))}
            </div>
          </div>
          <div className="md:col-span-4 flex items-center gap-3">
            <button className="btn-primary">Add to team</button>
            <span className="text-[12px] text-[#6b7280]">Leave the PIN blank and a random one is generated. Tell them in person; they can change it under Me in the app.</span>
          </div>
        </form>
      )}

      {groups.map((g) => (
        <section key={g.role} className="card !p-0 mb-4 overflow-x-auto">
          <div className="px-5 py-3 border-b border-[#f3f4f6] flex items-baseline gap-2">
            <h2 className="font-semibold">{ROLE_LABEL[g.role]}</h2>
            <span className="text-[12px] text-[#9ca3af]">{g.people.length}</span>
          </div>
          <table className="table [&_td]:px-5 [&_th]:px-5 [&_td]:py-2.5 [&_td]:align-middle">
            <thead><tr><th>Person</th><th>Position</th><th>Stores</th><th>App</th>{showPay && <th>Rate</th>}<th>Role</th><th>PIN</th><th></th></tr></thead>
            <tbody>
              {g.people.map((r) => {
                const lastUse = r.lastClockIn ?? r.lastAppUse;
                const appState = !r.lastAppUse ? "not yet" : r.lastClockIn && new Date(r.lastClockIn).getTime() > weekAgo ? "active" : "installed";
                return (
                  <tr key={r.userId} className={r.active ? "" : "opacity-50"}>
                    <td className="min-w-[210px]">
                      <div className="font-medium">{r.name ?? r.email}{!r.active && <Badge tone="bad">inactive</Badge>}</div>
                      <div className="text-[12px] text-[#6b7280]">{r.phone ?? ""}{r.email ? ` · ${r.email}` : ""}</div>
                    </td>
                    <td className="text-[13px]">{r.position ?? <span className="text-[#9ca3af]">—</span>}</td>
                    <td className="text-[13px] min-w-[150px]">{(r.allStores ?? []).map((s) => <span key={s} className={`inline-block whitespace-nowrap rounded-md px-1.5 py-0.5 mr-1 mb-0.5 text-[12px] ${s === active.name ? "bg-[#111827] text-white" : "bg-[#f3f4f6]"}`}>{s}</span>)}</td>
                    <td className="text-[13px]">
                      {appState === "active" ? <Badge tone="good">active</Badge> : appState === "installed" ? <Badge tone="info">signed in</Badge> : <Badge tone="warn">not yet</Badge>}
                      {lastUse && <div className="text-[11px] text-[#9ca3af]">{new Date(lastUse).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}</div>}
                    </td>
                    {showPay && <td className="text-[13px] whitespace-nowrap">{r.hourlyRateCents != null ? `${money(r.hourlyRateCents)}/h` : "—"}</td>}
                    <td>
                      {["manager", "shift_lead", "staff"].includes(r.role) ? (
                        <form action={updateMember} className="flex gap-1.5 items-center">
                          <input type="hidden" name="userId" value={r.userId} />
                          <input type="hidden" name="locationId" value={active.id} />
                          <select name="role" className="input !w-auto !py-1 !text-[13px]" defaultValue={r.role}>
                            <option value="staff">Staff</option><option value="shift_lead">Shift manager</option><option value="manager">Store manager</option>
                          </select>
                          {showPay && <input name="hourlyRate" type="number" step="0.25" className="input !w-20 !py-1 !text-[13px]" defaultValue={r.hourlyRateCents != null ? (r.hourlyRateCents / 100).toFixed(2) : ""} placeholder="rate" />}
                          <button className="btn-secondary btn-sm">Save</button>
                        </form>
                      ) : <span className="text-[13px] text-[#6b7280]">{ROLE_LABEL[r.role]}</span>}
                    </td>
                    <td>
                      <form action={setPin} className="flex gap-1 items-center">
                        <input type="hidden" name="userId" value={r.userId} />
                        <input name="pin" inputMode="numeric" pattern="\d{4,6}" className="input !w-20 !py-1 !text-[13px]" placeholder={r.hasPin ? "••••" : "none"} />
                        <button className="btn-secondary btn-sm">{r.hasPin ? "Reset" : "Set"}</button>
                      </form>
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <form action={removeFromLocation} className="inline"><input type="hidden" name="userId" value={r.userId} /><input type="hidden" name="locationId" value={active.id} /><button className="text-[12px] text-[#6b7280] hover:underline mr-3">Remove from store</button></form>
                      {r.active && <form action={deactivateUser} className="inline"><input type="hidden" name="userId" value={r.userId} /><button className="text-[12px] text-red-700 hover:underline">Deactivate</button></form>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}

      {rows.length === 0 && <div className="card text-sm text-[#6b7280]">Nobody on this store yet. Add the first person above.</div>}

      <details className="card mt-2">
        <summary className="font-semibold cursor-pointer text-sm">Invite a manager by email (admin web access)</summary>
        <form action={createInvite} className="grid gap-3 md:grid-cols-4 items-end mt-3">
          <div><label className="label">Name</label><input name="name" className="input" required /></div>
          <div><label className="label">Email</label><input name="email" type="email" className="input" required /></div>
          <div><label className="label">Role</label>
            <select name="role" className="input" defaultValue="manager">
              <option value="shift_lead">Shift manager</option>
              <option value="manager">Store manager</option>
              {(viewer.isOwner || viewer.isFranchisor) && <option value="owner">Owner (all stores in the company)</option>}
            </select>
          </div>
          {showPay && <div><label className="label">Hourly rate (CAD)</label><input name="hourlyRate" type="number" step="0.25" className="input" /></div>}
          <div className="md:col-span-3">
            <label className="label">Stores</label>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
              {myManaged.map((l) => (
                <label key={l.id} className="flex items-center gap-1.5"><input type="checkbox" name="locationIds" value={l.id} defaultChecked={l.id === active.id} /> {l.name}</label>
              ))}
            </div>
          </div>
          <div><button className="btn-primary">Send invite</button></div>
        </form>
        {pending.length > 0 && (
          <ul className="text-sm space-y-1 mt-4">
            {pending.map((i) => (
              <li key={i.id} className="flex items-center gap-3">
                <span>{i.name} · {i.email} · <span className="text-[#6b7280]">{ROLE_LABEL[i.role]}</span>{i.expiresAt < new Date() && <Badge tone="bad">expired</Badge>}</span>
                <form action={resendInvite}><input type="hidden" name="inviteId" value={i.id} /><button className="btn-secondary btn-sm">Resend</button></form>
              </li>
            ))}
          </ul>
        )}
      </details>
    </Shell>
  );
}

import { redirect } from "next/navigation";
import { eq, inArray } from "drizzle-orm";
import QRCode from "qrcode";
import { requireViewer, canManage } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { db } from "@/db";
import { employeeProfiles, memberships, pushSubscriptions, users } from "@/db/schema";
import { fmtDate } from "@/lib/dates";

export default async function TeamIds({ searchParams }: { searchParams: Promise<{ location?: string; print?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const managed = viewer.locations.filter((l) => canManage(viewer, l.id));
  if (!managed.length) redirect("/dashboard");
  const shown = sp.location ? managed.filter((l) => l.id === sp.location) : managed;
  const rows = await db
    .select({ u: users, p: employeeProfiles, role: memberships.role, locationId: memberships.locationId })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .leftJoin(employeeProfiles, eq(employeeProfiles.userId, users.id))
    .where(inArray(memberships.locationId, shown.map((l) => l.id)));
  const people = [...new Map(rows.map((r) => [r.u.id, r])).values()].sort((a, b) => (a.u.name ?? "").localeCompare(b.u.name ?? ""));
  const subs = await db.select({ userId: pushSubscriptions.userId }).from(pushSubscriptions).where(inArray(pushSubscriptions.userId, people.map((p) => p.u.id).concat("-")));
  const hasPush = new Set(subs.map((s) => s.userId));
  const qrs = sp.print ? await Promise.all(people.map((p) => QRCode.toString(JSON.stringify({ t: "chaibar-staff", id: p.u.id, n: p.p?.employeeNumber }), { type: "svg", margin: 0, width: 90, color: { dark: "#5b3a1e", light: "#ffffff" } }))) : [];

  if (sp.print) {
    return (
      <main className="p-6 bg-white grid grid-cols-3 gap-4 print:grid-cols-3">
        {people.map((p, i) => (
          <div key={p.u.id} className="border border-[#e8e2d9] rounded-xl overflow-hidden break-inside-avoid">
            <div className="bg-[#5b3a1e] text-white px-3 py-2"><div className="text-[9px] uppercase tracking-widest opacity-70">The Chai Bar · Team</div><div className="font-bold">{p.u.name}</div><div className="text-[11px] opacity-90">{p.p?.position ?? p.role.replace("_", " ")}</div></div>
            <div className="p-3 flex gap-3 items-center"><div className="w-[90px] h-[90px] shrink-0 [&_svg]:w-full [&_svg]:h-full" dangerouslySetInnerHTML={{ __html: qrs[i] }} /><div className="text-xs"><div className="text-[9px] uppercase text-[#7a6a5c]">Employee #</div><div className="font-bold tracking-wider">{p.p?.employeeNumber ?? "—"}</div><div className="text-[9px] uppercase text-[#7a6a5c] mt-1">Store</div><div>{shown.find((l) => l.id === p.locationId)?.name}</div></div></div>
          </div>
        ))}
      </main>
    );
  }

  return (
    <Shell viewer={viewer} locationId={sp.location ?? null}>
      <PageTitle title="Team IDs" subtitle="Every person's employee number, app status and PIN. Print badges for the wall or lanyards." actions={<a className="btn-secondary" href={`/team?${sp.location ? `location=${sp.location}&` : ""}print=1`} target="_blank">Print badges</a>} />
      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>Employee #</th><th>Name</th><th>Role</th><th>Store</th><th>Mobile</th><th>App</th><th>PIN</th><th>Since</th></tr></thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.u.id} className={p.u.active ? "" : "opacity-50"}>
                <td className="font-mono font-semibold">{p.p?.employeeNumber ?? <Badge tone="warn">pending</Badge>}</td>
                <td>{p.u.name}<div className="text-xs text-[#7a6a5c]">{p.u.email}</div></td>
                <td>{p.role.replace("_", " ")}</td>
                <td>{rows.filter((r) => r.u.id === p.u.id).map((r) => shown.find((l) => l.id === r.locationId)?.name).filter(Boolean).join(", ")}</td>
                <td>{p.u.phone ?? "—"}</td>
                <td>{hasPush.has(p.u.id) ? <Badge tone="good">installed · push on</Badge> : <Badge>not yet</Badge>}</td>
                <td>{p.u.pinHash ? <Badge tone="good">set</Badge> : <Badge tone="warn">none</Badge>}</td>
                <td className="text-xs">{p.p?.startDate ? fmtDate(p.p.startDate) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}

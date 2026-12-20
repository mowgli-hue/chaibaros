import QRCode from "qrcode";
import { eq } from "drizzle-orm";
import { signOut } from "@/auth";
import { requireViewer } from "@/lib/access";
import Link from "next/link";
import { AppShell, Card } from "@/components/app/shell";
import { staffLogout } from "@/actions/staff-app";
import { Badge } from "@/components/shell";
import { Pwa } from "@/components/app/pwa";
import { db } from "@/db";
import { employeeProfiles, pushSubscriptions, users } from "@/db/schema";
import { assignEmployeeNumber } from "@/lib/employee";
import { setPin } from "@/actions/staff";
import { updateMe } from "@/actions/me";

export default async function MePage() {
  const viewer = await requireViewer();
  const [me] = await db.select().from(users).where(eq(users.id, viewer.id));
  let [profile] = await db.select().from(employeeProfiles).where(eq(employeeProfiles.userId, viewer.id));
  if (!profile?.employeeNumber && viewer.locations[0]) {
    await assignEmployeeNumber(viewer.id, viewer.locations[0].organizationId);
    [profile] = await db.select().from(employeeProfiles).where(eq(employeeProfiles.userId, viewer.id));
  }
  const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, viewer.id));
  const badgePayload = JSON.stringify({ t: "chaibar-staff", id: viewer.id, n: profile?.employeeNumber });
  const qr = await QRCode.toString(badgePayload, { type: "svg", margin: 1, width: 160, color: { dark: "#5b3a1e", light: "#ffffff" } });
  const roleLabel = [...new Set(viewer.locations.map((l) => l.role.replace("_", " ")))].join(" · ");

  return (
    <AppShell viewer={viewer} active="/app/me" title="Me" subtitle="Your ID, PIN and settings">
      <div className="card !p-0 overflow-hidden">
        <div className="bg-[var(--chai)] text-white px-5 pt-5 pb-4">
          <div className="text-[11px] uppercase tracking-widest opacity-70">The Chai Bar · Team member</div>
          <div className="text-2xl font-bold mt-1">{me.name}</div>
          <div className="text-sm opacity-90">{profile?.position ?? roleLabel}</div>
        </div>
        <div className="px-5 py-4 flex items-center gap-4">
          <div className="w-[120px] h-[120px] shrink-0 rounded-lg border border-[var(--line)] p-1 bg-white [&_svg]:w-full [&_svg]:h-full" dangerouslySetInnerHTML={{ __html: qr }} />
          <div className="text-sm space-y-1">
            <div><span className="text-[#7a6a5c] text-xs uppercase tracking-wide block">Employee #</span><b className="text-lg tracking-wider">{profile?.employeeNumber ?? "—"}</b></div>
            <div><span className="text-[#7a6a5c] text-xs uppercase tracking-wide block">Stores</span>{viewer.locations.map((l) => l.name).join(", ")}</div>
            <div><span className="text-[#7a6a5c] text-xs uppercase tracking-wide block">Since</span>{profile?.startDate ? profile.startDate.toLocaleDateString("en-CA") : "—"}</div>
          </div>
        </div>
        <div className="px-5 pb-4 text-[12px] text-[#7a6a5c]">This is your staff ID. Your PIN signs you in here and on the store iPad.</div>
      </div>

      <Card title="Notifications & install">
        <Pwa vapidPublicKey={process.env.VAPID_PUBLIC_KEY ?? null} subscribed={subs.length > 0} />
        <p className="text-xs text-[#7a6a5c] mt-2">On iPhone: Share → “Add to Home Screen”, then turn on notifications here. On Android: tap “Install app”.</p>
      </Card>

      <Card title="My details">
        <form action={updateMe} className="space-y-2">
          <div><label className="label">Name</label><input name="name" className="input" defaultValue={me.name ?? ""} required /></div>
          <div><label className="label">Mobile</label><input name="phone" className="input" defaultValue={me.phone ?? ""} placeholder="604…" /></div>
          <div><label className="label">Emergency contact</label><input name="emergencyContact" className="input" defaultValue={profile?.emergencyContact ?? ""} placeholder="Name · phone" /></div>
          <div><label className="label">Language</label><select name="locale" className="input" defaultValue={me.locale}><option value="en">English</option><option value="pa">ਪੰਜਾਬੀ</option><option value="hi">हिन्दी</option></select></div>
          <button className="btn-secondary w-full">Save</button>
        </form>
      </Card>

      <Card title="More">
        <div className="grid grid-cols-2 gap-2 text-[15px]">
          <Link href="/app/chat" className="rounded-xl border border-[#e2d9cd] px-3 py-3 font-medium">Team chat</Link>
          <Link href="/app/learn" className="rounded-xl border border-[#e2d9cd] px-3 py-3 font-medium">Training</Link>
        </div>
      </Card>

      <Card title="My PIN">
        <form action={setPin} className="flex gap-2 items-end">
          <div className="flex-1"><label className="label">{me.pinHash ? "Change PIN" : "Set PIN"}</label><input name="pin" inputMode="numeric" pattern="\d{4,6}" className="input" placeholder="4–6 digits" required /></div>
          <button className="btn-secondary">Save</button>
        </form>
        {!me.pinHash && <p className="text-xs text-amber-800 mt-2"><Badge tone="warn">no PIN</Badge> Set a PIN so you can sign in on your phone and the store iPad.</p>}
      </Card>

      {viewer.authKind === "staff" ? (
        <form action={staffLogout}><button className="btn-secondary w-full">Sign out</button></form>
      ) : (
        <form action={async () => { "use server"; await signOut({ redirectTo: "/login" }); }}><button className="btn-secondary w-full">Sign out</button></form>
      )}
      <p className="text-center text-[12px] text-[#7a6a5c]">{me.phone ?? viewer.email}</p>
    </AppShell>
  );
}

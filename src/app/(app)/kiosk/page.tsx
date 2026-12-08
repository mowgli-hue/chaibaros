import { redirect } from "next/navigation";
import { requireViewer, pickLocation } from "@/lib/access";
import { Kiosk } from "@/components/kiosk";
import { punchPin, punchQr } from "@/actions/kiosk";
import { env } from "@/lib/env";

/** Full-screen clock station for the store iPad. A manager signs the device in once; staff punch by badge QR or PIN. */
export default async function KioskPage({ searchParams }: { searchParams: Promise<{ location?: string }> }) {
  const viewer = await requireViewer();
  const { location } = await searchParams;
  const active = pickLocation(viewer, location);
  if (!active) redirect("/dashboard");
  return (
    <main className="min-h-dvh bg-[var(--chai-light)] p-6 max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-4"><div><div className="text-xs uppercase tracking-widest text-[#7a6a5c]">{env.appName} · clock station</div><h1 className="text-2xl font-semibold">{active.name}</h1></div><a href={`/schedule?location=${active.id}`} className="text-sm text-[#7a6a5c] underline">manager view</a></div>
      <Kiosk locationId={active.id} locationName={active.name} punchPin={punchPin} punchQr={punchQr} />
    </main>
  );
}

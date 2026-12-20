import Link from "next/link";
import type { Viewer } from "@/lib/access";

const tabs = [
  { href: "/app", label: "Clock", icon: "clock" },
  { href: "/app/shifts", label: "Shifts", icon: "calendar" },
  { href: "/app/availability", label: "Availability", icon: "sliders" },
  { href: "/app/report", label: "Report", icon: "alert" },
  { href: "/app/me", label: "Me", icon: "user" },
] as const;

function Icon({ name, active }: { name: (typeof tabs)[number]["icon"]; active: boolean }) {
  const p = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: active ? 2.2 : 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (name) {
    case "clock": return <svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
    case "calendar": return <svg {...p}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>;
    case "sliders": return <svg {...p}><path d="M4 8h10M18 8h2M4 16h4M12 16h8" /><circle cx="16" cy="8" r="2" /><circle cx="10" cy="16" r="2" /></svg>;
    case "alert": return <svg {...p}><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 10v4M12 17.5v.5" /></svg>;
    case "user": return <svg {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" /></svg>;
  }
}

/**
 * Phone: header + bottom tabs, single column.
 * Desktop (md+): fixed left sidebar, content fills the screen in a responsive grid.
 */
export function AppShell({ viewer, active, title, subtitle, children, right }: { viewer: Viewer; active: string; title?: string; subtitle?: string; children: React.ReactNode; right?: React.ReactNode }) {
  const first = viewer.name?.split(" ")[0] ?? "there";
  return (
    <div className="min-h-dvh bg-[#f4f5f7] text-[#111827] md:flex">
      {/* Desktop sidebar */}
      <aside className="hidden md:flex md:flex-col w-60 shrink-0 bg-white border-r border-[#e5e7eb] h-dvh sticky top-0">
        <div className="px-5 pt-6 pb-4">
          <div className="text-[12px] uppercase tracking-wider text-[#6b7280]">The Chai Bar</div>
          <div className="text-[17px] font-semibold">Team</div>
        </div>
        <nav className="px-3 space-y-0.5">
          {tabs.map((t) => {
            const on = active === t.href;
            return (
              <Link key={t.href} href={t.href} className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-[15px] ${on ? "bg-[#111827] text-white font-medium" : "text-[#374151] hover:bg-[#f3f4f6]"}`}>
                <Icon name={t.icon} active={on} />
                {t.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto px-5 py-4 text-[13px] text-[#6b7280] border-t border-[#e5e7eb]">
          <div className="font-medium text-[#111827] truncate">{viewer.name}</div>
          <div className="truncate">{viewer.locations.map((l) => l.name).join(" · ")}</div>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col max-w-lg mx-auto w-full md:max-w-none md:mx-0">
        <header className="px-5 pt-[max(env(safe-area-inset-top),20px)] pb-2 md:px-10 md:pt-8 md:pb-4 flex items-end gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[13px] text-[#6b7280]">{subtitle ?? "The Chai Bar"}</div>
            <h1 className="font-semibold text-[26px] md:text-[30px] leading-tight tracking-tight truncate">{title ?? `Hi ${first}`}</h1>
          </div>
          {right}
        </header>
        <main className="flex-1 px-4 py-3 pb-28 space-y-4 md:px-10 md:pb-10 md:grid md:grid-cols-2 xl:grid-cols-3 md:gap-5 md:space-y-0 md:items-start md:content-start">{children}</main>
      </div>

      {/* Phone tabs */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 max-w-lg mx-auto bg-white/95 backdrop-blur border-t border-[#e5e7eb] grid grid-cols-5 pb-[env(safe-area-inset-bottom)]">
        {tabs.map((t) => {
          const on = active === t.href;
          return (
            <Link key={t.href} href={t.href} className={`flex flex-col items-center gap-0.5 pt-2.5 pb-2 text-[11px] ${on ? "text-[#111827] font-semibold" : "text-[#6b7280]"}`}>
              <Icon name={t.icon} active={on} />
              {t.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export function Card({ title, children, className = "" }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-[#e5e7eb] bg-white p-4 md:p-5 ${className}`}>
      {title && <h2 className="text-[13px] font-semibold uppercase tracking-wide text-[#6b7280] mb-3">{title}</h2>}
      {children}
    </section>
  );
}

export function Notice({ children, tone = "ok" }: { children: React.ReactNode; tone?: "ok" | "warn" | "bad" }) {
  const c = tone === "ok" ? "bg-green-50 text-green-900 border-green-200" : tone === "warn" ? "bg-amber-50 text-amber-900 border-amber-200" : "bg-red-50 text-red-900 border-red-200";
  return <div className={`rounded-xl border px-4 py-3 text-[15px] md:col-span-full ${c}`}>{children}</div>;
}

export function Chip({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "ok" | "warn" | "bad" | "info" }) {
  const c = { neutral: "bg-[#f3f4f6] text-[#4b5563]", ok: "bg-green-100 text-green-800", warn: "bg-amber-100 text-amber-800", bad: "bg-red-100 text-red-800", info: "bg-blue-100 text-blue-800" }[tone];
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-[12px] font-medium ${c}`}>{children}</span>;
}

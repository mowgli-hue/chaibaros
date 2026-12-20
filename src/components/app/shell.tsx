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
  const p = { width: 24, height: 24, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: active ? 2.2 : 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (name) {
    case "clock": return <svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
    case "calendar": return <svg {...p}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>;
    case "sliders": return <svg {...p}><path d="M4 8h10M18 8h2M4 16h4M12 16h8" /><circle cx="16" cy="8" r="2" /><circle cx="10" cy="16" r="2" /></svg>;
    case "alert": return <svg {...p}><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 10v4M12 17.5v.5" /></svg>;
    case "user": return <svg {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" /></svg>;
  }
}

export function AppShell({ viewer, active, title, subtitle, children, right }: { viewer: Viewer; active: string; title?: string; subtitle?: string; children: React.ReactNode; right?: React.ReactNode }) {
  const first = viewer.name?.split(" ")[0] ?? "there";
  return (
    <div className="min-h-dvh flex flex-col bg-[#f7f3ee] max-w-lg mx-auto w-full text-[#1f1a16]">
      <header className="px-5 pt-[max(env(safe-area-inset-top),20px)] pb-2 flex items-end gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-[13px] text-[#8a7a6c]">{subtitle ?? "The Chai Bar"}</div>
          <h1 className="font-semibold text-[26px] leading-tight tracking-tight truncate">{title ?? `Hi ${first}`}</h1>
        </div>
        {right}
      </header>
      <main className="flex-1 px-4 py-3 pb-28 space-y-4">{children}</main>
      <nav className="fixed bottom-0 inset-x-0 max-w-lg mx-auto bg-white/95 backdrop-blur border-t border-[#e9e2d8] grid grid-cols-5 pb-[env(safe-area-inset-bottom)]">
        {tabs.map((t) => {
          const on = active === t.href;
          return (
            <Link key={t.href} href={t.href} className={`flex flex-col items-center gap-0.5 pt-2.5 pb-2 text-[11px] ${on ? "text-[#5b3a1e] font-semibold" : "text-[#8a7a6c]"}`}>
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
    <section className={`rounded-2xl border border-[#e9e2d8] bg-white p-4 ${className}`}>
      {title && <h2 className="text-[13px] font-semibold uppercase tracking-wide text-[#8a7a6c] mb-3">{title}</h2>}
      {children}
    </section>
  );
}

export function Notice({ children, tone = "ok" }: { children: React.ReactNode; tone?: "ok" | "warn" | "bad" }) {
  const c = tone === "ok" ? "bg-green-50 text-green-900 border-green-200" : tone === "warn" ? "bg-amber-50 text-amber-900 border-amber-200" : "bg-red-50 text-red-900 border-red-200";
  return <div className={`rounded-xl border px-4 py-3 text-[15px] ${c}`}>{children}</div>;
}

export function Chip({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "ok" | "warn" | "bad" | "info" }) {
  const c = { neutral: "bg-[#f1ebe3] text-[#6b5b4d]", ok: "bg-green-100 text-green-800", warn: "bg-amber-100 text-amber-800", bad: "bg-red-100 text-red-800", info: "bg-blue-100 text-blue-800" }[tone];
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-[12px] font-medium ${c}`}>{children}</span>;
}

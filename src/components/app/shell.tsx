import Link from "next/link";
import type { Viewer } from "@/lib/access";

const tabs = [
  { href: "/app", label: "Home", icon: "⌂" },
  { href: "/app/shifts", label: "Shifts", icon: "▦" },
  { href: "/app/chat", label: "Chat", icon: "✉" },
  { href: "/app/learn", label: "Learn", icon: "◎" },
  { href: "/app/me", label: "Me", icon: "◉" },
];

export function AppShell({ viewer, active, title, unreadChat = 0, children, right }: { viewer: Viewer; active: string; title?: string; unreadChat?: number; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="min-h-dvh flex flex-col bg-[var(--chai-light)] max-w-lg mx-auto w-full">
      <header className="sticky top-0 z-10 bg-[var(--chai)] text-white px-4 pt-[max(env(safe-area-inset-top),12px)] pb-3 flex items-center gap-3">
        <div className="flex-1">
          <div className="text-[11px] uppercase tracking-wider opacity-70">The Chai Bar · Team</div>
          <div className="font-semibold text-lg leading-tight">{title ?? `Hi ${viewer.name?.split(" ")[0] ?? "there"}`}</div>
        </div>
        {right}
      </header>
      <main className="flex-1 px-4 py-4 pb-24 space-y-4">{children}</main>
      <nav className="fixed bottom-0 inset-x-0 max-w-lg mx-auto bg-white border-t border-[var(--line)] grid grid-cols-5 pb-[env(safe-area-inset-bottom)]">
        {tabs.map((t) => (
          <Link key={t.href} href={t.href} className={`flex flex-col items-center py-2 text-[11px] ${active === t.href ? "text-[var(--chai)] font-semibold" : "text-[#7a6a5c]"}`}>
            <span className="text-xl leading-none relative">
              {t.icon}
              {t.href === "/app/chat" && unreadChat > 0 && <span className="absolute -top-1 -right-3 bg-red-600 text-white rounded-full text-[9px] px-1 leading-4">{unreadChat > 9 ? "9+" : unreadChat}</span>}
            </span>
            {t.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

export function Card({ title, children, className = "" }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`card !p-4 ${className}`}>
      {title && <h2 className="font-semibold mb-2">{title}</h2>}
      {children}
    </section>
  );
}

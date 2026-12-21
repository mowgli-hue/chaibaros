"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

export type NavItem = { href: string; label: string; icon: IconName; badge?: number; keepLocation?: boolean };
export type NavGroup = { title?: string; items: NavItem[] };

export type IconName =
  | "today" | "orders" | "schedule" | "team" | "problems" | "menu" | "inventory" | "close" | "reports"
  | "bank" | "marketing" | "loyalty" | "customers" | "training" | "compliance" | "integrations" | "locations" | "brand" | "ids" | "kiosk" | "timesheets" | "chat";

const paths: Record<IconName, string> = {
  today: "M8 2v3M16 2v3M3 9h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
  orders: "M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0",
  schedule: "M4 4h16v16H4zM4 10h16M10 4v16",
  team: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  problems: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  menu: "M4 6h16M4 12h16M4 18h10",
  inventory: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  close: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM12 6v6l4 2",
  reports: "M3 3v18h18M7 14l4-4 4 4 5-6",
  bank: "M3 10h18M5 10v9M9 10v9M15 10v9M19 10v9M2 19h20M12 3 2 8h20z",
  marketing: "M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15 9a3 3 0 0 1 0 6M18 6a7 7 0 0 1 0 12",
  loyalty: "M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",
  customers: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8",
  training: "M2 7l10-4 10 4-10 4zM6 9v6c0 1.5 3 3 6 3s6-1.5 6-3V9",
  compliance: "M9 11l3 3 7-7M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9",
  integrations: "M9 3H5a2 2 0 0 0-2 2v4M15 3h4a2 2 0 0 1 2 2v4M9 21H5a2 2 0 0 1-2-2v-4M15 21h4a2 2 0 0 0 2-2v-4M8 12h8",
  locations: "M12 22s7-6.5 7-12a7 7 0 1 0-14 0c0 5.5 7 12 7 12zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6",
  brand: "M4 4h16v6H4zM4 14h16v6H4z",
  ids: "M3 5h18v14H3zM7 9h4v4H7zM14 9h4M14 13h4",
  kiosk: "M3 4h18v12H3zM8 20h8M12 16v4",
  timesheets: "M12 8v4l3 3M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0",
  chat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
};

export function Icon({ name, className = "w-[18px] h-[18px]" }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}

export function Sidebar({
  groups, appName, userName, locations, locationId, signOut,
}: {
  groups: NavGroup[]; appName: string; userName: string; locations: { id: string; name: string }[]; locationId: string | null; signOut: () => Promise<void>;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const q = locationId ? `?location=${locationId}` : "";

  const nav = (
    <nav className="flex-1 overflow-y-auto px-2 py-2">
      {groups.map((g, i) => (
        <div key={i} className={i > 0 ? "mt-4" : ""}>
          {g.title && <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]">{g.title}</div>}
          {g.items.map((n) => {
            const active = pathname === n.href || (n.href !== "/dashboard" && pathname.startsWith(n.href + "/"));
            return (
              <Link
                key={n.href}
                href={n.keepLocation === false ? n.href : `${n.href}${q}`}
                onClick={() => setOpen(false)}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-[7px] text-[13.5px] ${active ? "bg-[#111827] text-white" : "text-[#374151] hover:bg-[#f3f4f6]"}`}
              >
                <Icon name={n.icon} className={`w-[17px] h-[17px] shrink-0 ${active ? "text-white" : "text-[#6b7280]"}`} />
                <span className="truncate">{n.label}</span>
                {n.badge ? <span className={`ml-auto rounded-full px-1.5 text-[11px] font-semibold leading-[18px] ${active ? "bg-white text-[#111827]" : "bg-[#dc2626] text-white"}`}>{n.badge}</span> : null}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );

  const store = (
    locations.length > 1 ? (
      <select
        className="w-full rounded-lg border border-[#e5e7eb] bg-white px-2.5 py-1.5 text-[13px] font-medium"
        value={locationId ?? ""}
        onChange={(e) => {
          document.cookie = `cb_loc=${e.target.value}; path=/; max-age=31536000; samesite=lax`;
          const next = new URLSearchParams(params.toString());
          next.set("location", e.target.value);
          router.push(`${pathname}?${next.toString()}`);
        }}
      >
        {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
    ) : locations[0] ? (
      <div className="px-1 text-[13px] font-medium truncate">{locations[0].name}</div>
    ) : null
  );

  const panel = (
    <div className="flex h-full flex-col">
      <div className="px-4 pt-4 pb-3">
        <Link href={`/dashboard${q}`} className="flex items-center gap-2">
          <span className="inline-block h-6 w-6 rounded-md bg-[#5b3a1e]" aria-hidden />
          <span className="text-[15px] font-semibold tracking-tight">{appName}</span>
        </Link>
      </div>
      <div className="px-3 pb-2">{store}</div>
      {nav}
      <div className="border-t border-[#e5e7eb] px-4 py-3 flex items-center justify-between gap-2">
        <span className="text-[12.5px] text-[#6b7280] truncate">{userName}</span>
        <form action={signOut}><button className="text-[12.5px] font-medium text-[#374151] hover:underline">Sign out</button></form>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden md:block fixed inset-y-0 left-0 w-[228px] border-r border-[#e5e7eb] bg-white">{panel}</aside>
      <div className="md:hidden sticky top-0 z-20 flex items-center gap-3 border-b border-[#e5e7eb] bg-white px-3 py-2">
        <button onClick={() => setOpen(true)} className="rounded-md p-1.5 hover:bg-[#f3f4f6]" aria-label="Menu">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5 h-5"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
        <span className="font-semibold text-[15px]">{appName}</span>
        <span className="ml-auto text-[12.5px] text-[#6b7280] truncate">{locations.find((l) => l.id === locationId)?.name}</span>
      </div>
      {open && (
        <div className="md:hidden fixed inset-0 z-30">
          <div className="absolute inset-0 bg-black/30" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[260px] bg-white shadow-xl">{panel}</aside>
        </div>
      )}
    </>
  );
}

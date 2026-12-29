import { signOut } from "@/auth";
import { env } from "@/lib/env";
import type { Viewer } from "@/lib/access";
import { openIssueCount } from "@/lib/issues";
import { db } from "@/db";
import { actionItems } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { Sidebar, type NavGroup } from "./sidebar";

const rank = { staff: 1, shift_lead: 2, manager: 3, owner: 4, franchisor: 5 } as const;

/**
 * Navigation by role. Store managers run their store; owners see money and
 * settings; the franchisor adds Brand. Anything a role can't act on is hidden,
 * not greyed out.
 */
function navFor(best: number, openProblems: number, openActionsCount: number): NavGroup[] {
  const can = (min: keyof typeof rank) => best >= rank[min];
  const groups: NavGroup[] = [];

  groups.push({
    items: [
      { href: "/dashboard", label: "Today", icon: "today" },
      { href: "/orders", label: "Orders", icon: "orders" },
      ...(can("shift_lead") ? [{ href: "/schedule", label: "Schedule", icon: "schedule" as const }] : []),
      ...(can("manager") ? [{ href: "/staff", label: "Team", icon: "team" as const }] : []),
      ...(can("shift_lead") ? [{ href: "/issues", label: "Problems", icon: "problems" as const, badge: openProblems }] : []),
      ...(can("manager") ? [{ href: "/actions", label: "Actions", icon: "chat" as const, badge: openActionsCount }] : []),
    ],
  });

  if (can("shift_lead")) {
    groups.push({
      title: "Store",
      items: [
        { href: "/menu", label: "Menu", icon: "menu" },
        { href: "/inventory", label: "Inventory", icon: "inventory" },
        { href: "/close", label: "Daily close", icon: "close" },
        { href: "/kiosk", label: "Clock station", icon: "kiosk" },
        ...(can("manager") ? [{ href: "/timesheets", label: "Timesheets", icon: "timesheets" as const }, { href: "/training", label: "Training", icon: "training" as const }] : []),
      ],
    });
  }

  if (can("manager")) {
    groups.push({
      title: "Business",
      items: [
        { href: "/reports", label: "Reports", icon: "reports" },
        ...(can("owner")
          ? [
              { href: "/bank", label: "Bank", icon: "bank" as const, keepLocation: false },
              { href: "/marketing", label: "Marketing", icon: "marketing" as const },
              { href: "/loyalty", label: "Loyalty", icon: "loyalty" as const },
              { href: "/customers", label: "Customers", icon: "customers" as const },
            ]
          : []),
      ],
    });
    groups.push({
      title: "Settings",
      items: [
        { href: "/integrations", label: "Integrations", icon: "integrations" },
        { href: "/compliance", label: "Compliance", icon: "compliance" },
        { href: "/team", label: "Team IDs", icon: "ids" },
        ...(can("owner") ? [{ href: "/locations", label: "Stores", icon: "locations" as const, keepLocation: false }] : []),
        ...(can("franchisor") ? [{ href: "/brand", label: "Brand", icon: "brand" as const, keepLocation: false }] : []),
      ],
    });
  }
  return groups;
}

export async function Shell({ viewer, locationId, children }: { viewer: Viewer; locationId: string | null; children: React.ReactNode }) {
  const openProblems = await openIssueCount(viewer.locations.filter((l) => rank[l.role] >= rank.shift_lead).map((l) => l.id));
  const best = Math.max(
    viewer.isFranchisor ? rank.franchisor : 0,
    viewer.isOwner ? rank.owner : 0,
    ...viewer.locations.map((l) => rank[l.role]),
  );
  const urgent = best >= rank.manager ? await db.select({ n: sql<number>`count(*)::int` }).from(actionItems).where(and(eq(actionItems.status, "open"), eq(actionItems.urgency, "now"))) : [{ n: 0 }];
  const groups = navFor(best, openProblems, urgent[0]?.n ?? 0);
  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }
  return (
    <div className="flex-1 min-h-screen bg-[#f6f7f9]">
      <Sidebar
        groups={groups}
        appName={env.appName}
        userName={viewer.name ?? viewer.email ?? ""}
        locations={viewer.locations.map((l) => ({ id: l.id, name: l.name }))}
        locationId={locationId}
        signOut={doSignOut}
      />
      <main className="md:pl-[228px]">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-8">{children}</div>
      </main>
    </div>
  );
}

export function PageTitle({ title, subtitle, actions }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 mb-6">
      <div>
        <h1 className="text-[22px] font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-[13px] text-[#6b7280] mt-1">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "good" | "warn" | "bad" | "info"; children: React.ReactNode }) {
  const cls = {
    neutral: "bg-[#f3f4f6] text-[#374151]",
    good: "bg-green-100 text-green-800",
    warn: "bg-amber-100 text-amber-800",
    bad: "bg-red-100 text-red-800",
    info: "bg-blue-100 text-blue-800",
  }[tone];
  return <span className={`badge ${cls}`}>{children}</span>;
}

import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { issues, locations, memberships, users, type IssueCategory } from "@/db/schema";
import { sendPushToUsers } from "./push";
import { sendMail, layout, button } from "./mail";
import { env } from "./env";
import type { Viewer } from "./access";

export const ISSUE_CATEGORIES: Array<{ value: IssueCategory; label: string; hint: string }> = [
  { value: "equipment", label: "Equipment", hint: "Grinder, espresso machine, fridge, POS, wifi…" },
  { value: "supplies", label: "Supplies", hint: "Running out of milk, cups, tea…" },
  { value: "staffing", label: "Staffing", hint: "No-show, short-staffed, need cover" },
  { value: "customer", label: "Customer", hint: "Complaint, refund, incident" },
  { value: "safety", label: "Safety", hint: "Injury, hazard, health inspector" },
  { value: "cleaning", label: "Cleaning / maintenance", hint: "Leak, lights, washroom" },
  { value: "other", label: "Other", hint: "" },
];

export const ISSUE_STATUS_LABEL = { open: "Open", in_progress: "Being handled", resolved: "Resolved" } as const;

/** Managers of the store + owners of its entity — the people who should hear about a problem there. */
export async function issueRecipients(locationId: string) {
  const [loc] = await db.select().from(locations).where(eq(locations.id, locationId));
  if (!loc) return [];
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, active: users.active })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(or(and(eq(memberships.locationId, locationId), eq(memberships.role, "manager")), and(eq(memberships.organizationId, loc.organizationId), eq(memberships.role, "owner"))));
  const seen = new Set<string>();
  return rows.filter((r) => r.active && !seen.has(r.id) && seen.add(r.id));
}

export async function createIssue(viewer: Viewer, input: { locationId: string; category: IssueCategory; priority: "normal" | "urgent"; title: string; details?: string }) {
  const [row] = await db.insert(issues).values({ ...input, reportedBy: viewer.id }).returning();
  const [loc] = await db.select().from(locations).where(eq(locations.id, input.locationId));
  const to = (await issueRecipients(input.locationId)).filter((r) => r.id !== viewer.id);
  const who = viewer.name ?? "A team member";
  const head = `${input.priority === "urgent" ? "URGENT · " : ""}${loc?.name ?? "Store"}: ${input.title}`;
  const url = `${env.appUrl}/issues?location=${input.locationId}`;
  await Promise.allSettled([
    sendPushToUsers(to.map((r) => r.id), { title: head, body: `${who} reported a ${input.category} problem${input.details ? ` — ${input.details.slice(0, 120)}` : ""}`, url, tag: `issue:${row.id}` }),
    ...to.filter((r) => r.email).map((r) =>
      sendMail({
        to: r.email!,
        subject: `[${env.appName}] ${head}`,
        text: `${who} reported at ${loc?.name}: ${input.title}\n${input.details ?? ""}\n\n${url}`,
        html: layout(head, `<p><b>${who}</b> reported a <b>${input.category}</b> problem at <b>${loc?.name}</b>.</p><p>${input.title}</p>${input.details ? `<p style="color:#555">${input.details}</p>` : ""}${button(url, "Open problems")}`),
      }),
    ),
  ]);
  return row;
}

export async function listIssues(locationIds: string[], opts: { status?: Array<"open" | "in_progress" | "resolved">; limit?: number } = {}) {
  if (!locationIds.length) return [];
  const where = opts.status ? and(inArray(issues.locationId, locationIds), inArray(issues.status, opts.status)) : inArray(issues.locationId, locationIds);
  return db.query.issues.findMany({ where, orderBy: [desc(issues.createdAt)], limit: opts.limit ?? 200, with: { location: true, reporter: { columns: { id: true, name: true } }, assignee: { columns: { id: true, name: true } } } });
}

export async function myIssues(userId: string, limit = 20) {
  return db.query.issues.findMany({ where: eq(issues.reportedBy, userId), orderBy: [desc(issues.createdAt)], limit, with: { location: true } });
}

export async function openIssueCount(locationIds: string[]) {
  if (!locationIds.length) return 0;
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(issues).where(and(inArray(issues.locationId, locationIds), inArray(issues.status, ["open", "in_progress"])));
  return r?.n ?? 0;
}

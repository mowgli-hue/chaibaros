import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { employeeProfiles, organizations, brands } from "@/db/schema";

/** CB-0001 style numbers, sequential per brand (shared across franchisees so a badge is unique network-wide). */
export async function assignEmployeeNumber(userId: string, organizationId: string) {
  const [p] = await db.select().from(employeeProfiles).where(eq(employeeProfiles.userId, userId));
  if (p?.employeeNumber) return p.employeeNumber;
  const [org] = await db.select().from(organizations).where(eq(organizations.id, organizationId));
  const [brand] = await db.select().from(brands).where(eq(brands.id, org.brandId));
  const prefix = brand.name.split(/\s+/).map((w) => w[0]).join("").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "CB";
  const [{ n }] = await db
    .select({ n: sql<number>`coalesce(max(nullif(regexp_replace(${employeeProfiles.employeeNumber}, '\\D', '', 'g'), '')::int), 0) + 1` })
    .from(employeeProfiles)
    .innerJoin(organizations, eq(organizations.id, employeeProfiles.organizationId))
    .where(eq(organizations.brandId, brand.id));
  const num = `${prefix}-${String(Number(n)).padStart(4, "0")}`;
  await db.insert(employeeProfiles).values({ userId, organizationId, employeeNumber: num }).onConflictDoUpdate({ target: employeeProfiles.userId, set: { employeeNumber: num } });
  return num;
}

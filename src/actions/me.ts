"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { employeeProfiles, users } from "@/db/schema";
import { requireViewer } from "@/lib/access";
import { normalizePhone } from "@/lib/orders";

export async function updateMe(formData: FormData) {
  const viewer = await requireViewer();
  const d = z.object({ name: z.string().min(1), phone: z.string().optional(), emergencyContact: z.string().optional(), locale: z.enum(["en", "pa", "hi"]).default("en") }).parse(Object.fromEntries(formData));
  await db.update(users).set({ name: d.name, phone: d.phone ? normalizePhone(d.phone) : null, locale: d.locale }).where(eq(users.id, viewer.id));
  if (viewer.locations[0]) {
    await db.insert(employeeProfiles).values({ userId: viewer.id, organizationId: viewer.locations[0].organizationId, emergencyContact: d.emergencyContact || null }).onConflictDoUpdate({ target: employeeProfiles.userId, set: { emergencyContact: d.emergencyContact || null } });
  }
  revalidatePath("/app/me");
}

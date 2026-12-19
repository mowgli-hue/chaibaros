/**
 * Production bootstrap — real structure only, no demo data.
 *
 *   The Chai Bar brand
 *   ├─ 1523025 B.C. Ltd.  → King George Blvd (Surrey)
 *   ├─ 1601813 B.C. Ltd.  → Scott Road (Delta), Kings Cross (Surrey, pre-opening)
 *   └─ 1569981 B.C. Ltd.  → White Rock
 *   Owner account (franchisor + owner of all three entities), standard chat
 *   channels, "Chai Club" loyalty program, and the three starter training modules.
 *
 * Idempotent: re-running does nothing once the brand exists.
 *
 *   OWNER_EMAIL=you@domain.ca npx tsx scripts/bootstrap.ts
 */
import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as s from "../src/db/schema";

const conn = postgres(process.env.DATABASE_URL!, { max: 1 });
const db = drizzle(conn, { schema: s });

const OWNER_EMAIL = (process.env.OWNER_EMAIL ?? "mowgli@junglelabsworld.com").toLowerCase();
const OWNER_NAME = process.env.OWNER_NAME ?? "Mowgli";

async function main() {
  const existing = await db.query.brands.findFirst({ where: (b, { eq }) => eq(b.slug, "the-chai-bar") });
  if (existing) {
    console.log("Brand already exists — nothing to do.");
    return;
  }

  const [brand] = await db
    .insert(s.brands)
    .values({ name: "The Chai Bar", slug: "the-chai-bar", royaltyPct: "6.00", adFundPct: "2.00", settings: { requiredCerts: ["business_licence", "health_permit", "foodsafe_l1", "insurance"] } })
    .returning();

  const [orgKG, orgSR, orgWR] = await db
    .insert(s.organizations)
    .values([
      { brandId: brand.id, name: "Chai Bar King George", legalName: "1523025 B.C. Ltd." },
      { brandId: brand.id, name: "Chai Bar Scott Road / Kings Cross", legalName: "1601813 B.C. Ltd." },
      { brandId: brand.id, name: "Chai Bar White Rock", legalName: "1569981 B.C. Ltd." },
    ])
    .returning();

  const stores = await db
    .insert(s.locations)
    .values([
      { brandId: brand.id, organizationId: orgKG.id, name: "King George Blvd", address: "10227 King George Blvd", city: "Surrey", province: "BC", status: "open" },
      { brandId: brand.id, organizationId: orgSR.id, name: "Scott Road (Delta)", city: "Delta", province: "BC", status: "open" },
      { brandId: brand.id, organizationId: orgSR.id, name: "Kings Cross", address: "#801, 7488 King George Blvd", city: "Surrey", province: "BC", status: "pre_opening" },
      { brandId: brand.id, organizationId: orgWR.id, name: "White Rock", city: "White Rock", province: "BC", status: "open" },
    ])
    .returning();
  const [kg, delta, kc, wr] = stores;

  const [owner] = await db.insert(s.users).values({ name: OWNER_NAME, email: OWNER_EMAIL, emailVerified: new Date() }).returning();

  await db.insert(s.memberships).values([
    { userId: owner.id, role: "franchisor", brandId: brand.id },
    { userId: owner.id, role: "owner", organizationId: orgKG.id },
    { userId: owner.id, role: "owner", organizationId: orgSR.id },
    { userId: owner.id, role: "owner", organizationId: orgWR.id },
  ]);

  const { ensureStandardChannels } = await import("../src/lib/chat");
  await ensureStandardChannels(brand.id, orgKG.id, [kg], owner.id);
  await ensureStandardChannels(brand.id, orgSR.id, [delta, kc], owner.id);
  await ensureStandardChannels(brand.id, orgWR.id, [wr], owner.id);

  await db.insert(s.loyaltyPrograms).values({ brandId: brand.id, name: "Chai Club" }).onConflictDoNothing();

  // Starter training (brand-level; edit under Training)
  const [mod1] = await db.insert(s.trainingModules).values({ brandId: brand.id, title: "Welcome to The Chai Bar", description: "Who we are, how a shift runs, and the three rules that never change.", category: "Onboarding", requiredForRoles: [], requiredBeforeFirstShift: true, passScore: 80, estimatedMinutes: 10, sortOrder: 0, createdBy: owner.id }).returning();
  await db.insert(s.trainingLessons).values([
    { moduleId: mod1.id, title: "Our story & standards", sortOrder: 0, body: "The Chai Bar started on King George Blvd with one idea: real chai, brewed fresh, served like it is at home.\n\nThree rules that never change:\n1. Chai is brewed to order — never held in a pot longer than 20 minutes.\n2. Greet within 10 seconds, even if you're busy.\n3. Clean as you go — the bar is wiped between every order." },
    { moduleId: mod1.id, title: "A shift from open to close", sortOrder: 1, body: "OPEN: clock in with your PIN, open the drawer with the float, check the fridge temps and log them.\n\nDURING: watch the order board — accept App Thru orders within 1 minute, start, mark ready. Sold-out? Toggle it so customers see it.\n\nCLOSE: count the drawer, declare tips, clock out. Manager locks the day." },
    { moduleId: mod1.id, title: "Using the Team app", sortOrder: 2, body: "Shifts: see yours, pick up open ones.\nChat: store channel for day-to-day, Announcements from managers — tap Got it when asked.\nLearn: required modules before your first shift.\nMe: your ID badge and PIN." },
  ]);
  await db.insert(s.trainingQuestions).values([
    { moduleId: mod1.id, prompt: "How long can brewed chai be held before it must be remade?", options: ["10 minutes", "20 minutes", "1 hour", "Until it runs out"], correctIndex: 1, sortOrder: 0, explanation: "20 minutes — fresh chai is the whole point." },
    { moduleId: mod1.id, prompt: "An App Thru order comes in while you're serving. You should…", options: ["Finish the line first", "Accept it within a minute, then keep serving", "Ignore until the line is clear"], correctIndex: 1, sortOrder: 1 },
    { moduleId: mod1.id, prompt: "Where do you set your store PIN?", options: ["Ask the manager", "Me tab in the Team app", "On the Clover"], correctIndex: 1, sortOrder: 2 },
  ]);
  const [mod3] = await db.insert(s.trainingModules).values({ brandId: brand.id, title: "Food safety basics (Fraser Health)", category: "Food safety", requiredForRoles: [], passScore: 80, estimatedMinutes: 15, sortOrder: 1, createdBy: owner.id }).returning();
  await db.insert(s.trainingLessons).values([{ moduleId: mod3.id, title: "Temps, sanitizer, hand-washing", sortOrder: 0, body: "Fridge ≤ 4°C, hot-hold ≥ 60°C, log twice a shift.\nSanitizer: 200 ppm chlorine or 200 ppm quat — test strip every change, every 2 hours.\nHands: 20 seconds, after phone, cash, bins, break." }]);
  await db.insert(s.trainingQuestions).values([
    { moduleId: mod3.id, prompt: "Fridge temperature must stay at or below…", options: ["4°C", "8°C", "10°C"], correctIndex: 0, sortOrder: 0 },
    { moduleId: mod3.id, prompt: "How often is the sanitizer bucket changed?", options: ["Once a shift", "Every 2 hours", "When it looks dirty"], correctIndex: 1, sortOrder: 1 },
  ]);

  console.log(`Bootstrapped The Chai Bar: 3 entities, 4 stores. Sign in as ${OWNER_EMAIL}.`);
}

main().then(() => conn.end()).then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });

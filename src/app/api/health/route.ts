import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { inboxMessages, locationIntegrations, webhookInbox } from "@/db/schema";
import { mailConfigured } from "@/lib/mail-ingest";
import { uberConfigured, uberEnv, uberToken } from "@/lib/uber";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — liveness for Railway, plus connector state for people.
 * Never returns a secret: only whether each key is set and whether it works.
 * ?deep=1 also exchanges the Uber client credentials for a token (one call to Uber).
 */
export async function GET(req: Request) {
  const started = Date.now();
  const deep = new URL(req.url).searchParams.get("deep") === "1";
  try {
    await db.execute(sql`select 1`);
    const clover = await db.select({ locationId: locationIntegrations.locationId, status: locationIntegrations.status, lastSyncAt: locationIntegrations.lastSyncAt }).from(locationIntegrations).where(eq(locationIntegrations.provider, "clover"));
    const uberMaps = await db.select({ locationId: locationIntegrations.locationId, status: locationIntegrations.status }).from(locationIntegrations).where(eq(locationIntegrations.provider, "uber_eats"));
    const [lastMail] = await db.select({ at: inboxMessages.createdAt }).from(inboxMessages).orderBy(desc(inboxMessages.createdAt)).limit(1);
    const [mailCount] = await db.select({ n: sql<number>`count(*)::int` }).from(inboxMessages);
    const [lastUberEvent] = await db.select({ at: webhookInbox.receivedAt, type: webhookInbox.eventType, verified: webhookInbox.verified }).from(webhookInbox).where(eq(webhookInbox.provider, "uber_eats")).orderBy(desc(webhookInbox.receivedAt)).limit(1);

    let uberAuth: string = "not checked";
    if (deep && uberConfigured()) {
      try { await uberToken(); uberAuth = "token ok"; } catch (e) { uberAuth = `failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`; }
    }

    return Response.json({
      ok: true,
      db: "up",
      ms: Date.now() - started,
      version: process.env.npm_package_version ?? "0.1.0",
      tz: process.env.TZ ?? null,
      internalCron: process.env.DISABLE_INTERNAL_CRON === "1" ? "off" : `every ${process.env.INTERNAL_CRON_MINUTES ?? 1} min`,
      email: process.env.RESEND_API_KEY ? "resend" : "console (magic links in logs)",
      clover: clover.map((c) => ({ location: c.locationId, status: c.status, lastSyncAt: c.lastSyncAt, minutesAgo: c.lastSyncAt ? Math.round((Date.now() - c.lastSyncAt.getTime()) / 60000) : null })),
      gmail: { configured: mailConfigured(), user: process.env.GMAIL_USER ? process.env.GMAIL_USER.replace(/^(..).*(@.*)$/, "$1…$2") : null, messagesStored: mailCount?.n ?? 0, lastStoredAt: lastMail?.at ?? null },
      agent: { model: process.env.ANTHROPIC_API_KEY ? (process.env.TRIAGE_MODEL ?? "claude-sonnet-5-5") : "not configured (rules only)" },
      uber: {
        configured: uberConfigured(),
        env: uberEnv().env,
        webhookSecret: Boolean(process.env.UBER_WEBHOOK_SECRET),
        auth: uberAuth,
        linkedStores: uberMaps.length,
        lastEvent: lastUberEvent ?? null,
      },
    });
  } catch (e) {
    return Response.json({ ok: false, db: "down", error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}

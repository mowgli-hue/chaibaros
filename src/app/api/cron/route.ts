import { eq } from "drizzle-orm";
import { db } from "@/db";
import { locationIntegrations } from "@/db/schema";
import { json } from "@/lib/api-auth";
import { syncClover } from "@/lib/clover";
import { retryDueWebhooks } from "@/lib/webhooks";
import { brands, campaigns } from "@/db/schema";
import { and, lte } from "drizzle-orm";
import { attributeCampaigns, runAutomations, runCampaign } from "@/lib/campaigns";
import { refreshSegmentCounts } from "@/lib/segments";
import { fetchNewMail, mailConfigured } from "@/lib/mail-ingest";
import { processUberEvents } from "@/lib/uber";
import { triagePending } from "@/lib/triage";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/cron?secret=CRON_SECRET — run every 2–5 minutes (Vercel cron / Railway cron / GitHub Actions). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const secret = url.searchParams.get("secret") ?? req.headers.get("authorization")?.replace("Bearer ", "");
  if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) return json({ error: "unauthorized" }, 401);
  const started = Date.now();
  const webhooks = await retryDueWebhooks();
  const clovers = await db.select().from(locationIntegrations).where(eq(locationIntegrations.provider, "clover"));
  const results: Record<string, unknown> = {};
  for (const li of clovers) {
    if (li.status === "disconnected") continue;
    try {
      results[li.locationId] = await syncClover(li.locationId);
    } catch (e) {
      results[li.locationId] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  // Marketing: scheduled campaigns, automations, attribution, segment counts (per brand).
  const marketing: Record<string, unknown> = {};
  const allBrands = await db.select({ id: brands.id }).from(brands);
  for (const b of allBrands) {
    const due = await db.select().from(campaigns).where(and(eq(campaigns.brandId, b.id), eq(campaigns.status, "scheduled"), lte(campaigns.scheduledAt, new Date())));
    const sending = await db.select().from(campaigns).where(and(eq(campaigns.brandId, b.id), eq(campaigns.status, "sending")));
    let sent = 0;
    for (const c of [...due, ...sending]) sent += (await runCampaign(c.id)).sent;
    const auto = await runAutomations(b.id);
    await attributeCampaigns(b.id);
    if (new Date().getMinutes() < 5) await refreshSegmentCounts(b.id); // hourly
    marketing[b.id] = { campaign_messages: sent, automation_messages: auto.sent };
  }
  // Delivery platform webhooks: drain anything unprocessed (orders must be accepted within Uber's window).
  let uber: unknown = null;
  try { uber = await processUberEvents(); } catch (e) { uber = { error: e instanceof Error ? e.message : String(e) }; }
  // Mailbox: every 15 minutes (the cron fires every 3), or on demand with ?mail=1.
  let mail: unknown = "not configured";
  if (mailConfigured() && (url.searchParams.get("mail") === "1" || new Date().getMinutes() % 15 === 0)) {
    try { mail = await fetchNewMail(); } catch (e) { mail = { error: e instanceof Error ? e.message : String(e) }; }
  }
  // Turn new mail into actions (model or rules); small batches every minute so it keeps up.
  let triage: unknown = null;
  try { triage = await triagePending(20); } catch (e) { triage = { error: e instanceof Error ? e.message : String(e) }; }
  return json({ ok: true, ms: Date.now() - started, webhooks_retried: webhooks, clover: results, marketing, mail, uber, triage });
}

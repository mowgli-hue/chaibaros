/**
 * In-process scheduler. Railway has no built-in cron for a web service, so the
 * server itself calls the cron route every 3 minutes (Clover order sync,
 * webhook retries, marketing automations). Set DISABLE_INTERNAL_CRON=1 to turn
 * it off when an external scheduler hits /api/cron instead.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.DISABLE_INTERNAL_CRON === "1" || !process.env.CRON_SECRET) return;
  const port = process.env.PORT ?? "3000";
  const url = `http://127.0.0.1:${port}/api/cron?secret=${encodeURIComponent(process.env.CRON_SECRET)}`;
  const everyMs = Number(process.env.INTERNAL_CRON_MINUTES ?? 3) * 60_000;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(55_000) });
      if (!res.ok) console.warn(`[cron] ${res.status} ${await res.text().catch(() => "")}`);
    } catch (e) {
      console.warn("[cron] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 20_000).unref?.();
  setInterval(tick, everyMs).unref?.();
  console.log(`[cron] internal scheduler every ${everyMs / 60000} min`);
}

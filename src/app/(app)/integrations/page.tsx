import { readProgress } from "@/lib/clover";
import { AutoRefresh } from "@/components/auto-refresh";
import { redirect } from "next/navigation";
import { requireViewer, pickLocation, canManage } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { CHANNEL_LABEL } from "@/components/channel";
import { db } from "@/db";
import { fmtDateTime } from "@/lib/dates";
import { connectClover, createApiClient, disconnectIntegration, revokeApiClient, runCloverImportMenu, runCloverSync, mapUberStoreAction, setUberAutoAccept } from "@/actions/integrations";
import { listUberStores, uberConfigured, uberEnv, type UberStore } from "@/lib/uber";
import { webhookInbox } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { env } from "@/lib/env";

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ location?: string; msg?: string }> }) {
  const viewer = await requireViewer();
  const sp = await searchParams;
  const active = pickLocation(viewer, sp.location);
  if (!active || !canManage(viewer, active.id)) redirect("/dashboard");
  const canApi = viewer.brandIds.includes(active.brandId) || (viewer.isOwner && viewer.locations.some((l) => l.brandId === active.brandId));

  const clover = await db.query.locationIntegrations.findFirst({ where: (l, { and, eq }) => and(eq(l.locationId, active.id), eq(l.provider, "clover")) });
  const clients = canApi ? await db.query.apiClients.findMany({ where: (c, { eq }) => eq(c.brandId, active.brandId), orderBy: (c, { desc }) => desc(c.createdAt) }) : [];
  const deliveries = canApi ? await db.query.webhookDeliveries.findMany({ orderBy: (w, { desc }) => desc(w.createdAt), limit: 15 }) : [];
  const cfg = (clover?.config ?? {}) as Record<string, string>;

  // Uber Eats Marketplace
  const uberRow = await db.query.locationIntegrations.findFirst({ where: (l, { and, eq }) => and(eq(l.locationId, active.id), eq(l.provider, "uber_eats")) });
  const uberCfg = (uberRow?.config ?? {}) as Record<string, string>;
  let uberStores: UberStore[] = [];
  let uberError: string | null = null;
  if (uberConfigured()) {
    try { uberStores = await listUberStores(); } catch (e) { uberError = e instanceof Error ? e.message : String(e); }
  }
  const uberEvents = canApi ? await db.select().from(webhookInbox).where(eq(webhookInbox.provider, "uber_eats")).orderBy(desc(webhookInbox.receivedAt)).limit(8) : [];

  return (
    <Shell viewer={viewer} locationId={active.id}>
      <PageTitle title={`Integrations · ${active.name}`} subtitle="Clover feed for this store, and API credentials for App Thru / Vlink / TiffinGo (brand-wide)." />
      {sp.msg && <div className="card !py-2 text-sm border-green-200 bg-green-50 text-green-900">{sp.msg}</div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card space-y-3">
          <div className="flex items-center justify-between"><h2 className="font-semibold">Clover POS</h2>{clover ? <Badge tone={clover.status === "connected" ? "good" : clover.status === "error" ? "bad" : "neutral"}>{clover.status}</Badge> : <Badge>not connected</Badge>}</div>
          <p className="text-xs text-[#6b7280]">Clover Dashboard → Setup → API Tokens → create a token with read access to Orders, Inventory, Payments, Customers (write on Inventory to mirror sold-outs). Merchant ID is in the dashboard URL.</p>
          <form action={connectClover} className="space-y-2">
            <input type="hidden" name="locationId" value={active.id} />
            <div><label className="label">Merchant ID</label><input name="merchantId" className="input" defaultValue={cfg.merchantId ?? ""} required /></div>
            <div><label className="label">API token</label><input name="apiToken" type="password" className="input" defaultValue={cfg.apiToken ?? ""} required /></div>
            <div><label className="label">Environment</label><select name="region" className="input" defaultValue={cfg.region ?? "prod"}><option value="prod">Production (api.clover.com)</option><option value="sandbox">Sandbox</option></select></div>
            <button className="btn-primary">Save & test connection</button>
          </form>
          {clover && clover.status !== "disconnected" && (
            <div className="text-sm space-y-2 border-t border-[var(--line)] pt-3">
              {cfg.merchantName && <div>Merchant: <b>{cfg.merchantName}</b></div>}
              <div className="text-xs text-[#6b7280]">Last sync: {clover.lastSyncAt ? fmtDateTime(clover.lastSyncAt) : "never"}{clover.lastSyncAt && Date.now() - clover.lastSyncAt.getTime() > 15 * 60000 && <span className="text-amber-700"> · delayed (expected every 3 min)</span>}{clover.lastError && <span className="text-red-700"> · {clover.lastError}</span>}</div>
              <div className="text-xs text-[#6b7280] mt-1">Orders arriving through Clover from Uber Eats, DoorDash, Skip or App Thru are recognised by their order type and recorded under that channel automatically.</div>
              {(() => { const p = readProgress(cfg as Record<string, string>); if (!p) return null; const sinceD = new Date(p.sinceMs).toLocaleDateString("en-CA"); return (
                <div className={`text-xs rounded-lg px-3 py-2 mt-2 ${p.error ? "bg-red-50 text-red-900" : p.running ? "bg-blue-50 text-blue-900" : "bg-green-50 text-green-900"}`}>
                  {p.running && <AutoRefresh seconds={5} />}
                  {p.running ? "Backfill running" : p.error ? "Backfill failed" : "Last backfill done"} · since {sinceD} · fetched {p.fetched}, imported {p.imported}, skipped {p.skipped}{p.error ? ` · ${p.error}` : ""}
                </div>); })()}
              <div className="flex flex-wrap gap-2">
                <form action={runCloverImportMenu}><input type="hidden" name="locationId" value={active.id} /><button className="btn-secondary btn-sm">Import menu from Clover</button></form>
                <form action={runCloverSync} className="flex gap-1 items-center"><input type="hidden" name="locationId" value={active.id} /><button className="btn-secondary btn-sm">Sync orders now</button></form>
                <form action={runCloverSync} className="flex gap-1 items-center"><input type="hidden" name="locationId" value={active.id} /><input name="backfillDays" type="number" className="input !w-20 !py-1" defaultValue={90} /><button className="btn-secondary btn-sm">Backfill days</button></form>
                <form action={disconnectIntegration}><input type="hidden" name="locationId" value={active.id} /><input type="hidden" name="provider" value="clover" /><button className="btn-secondary btn-sm">Disconnect</button></form>
              </div>
              <p className="text-xs text-[#6b7280]">Automatic sync: point a cron at <code>{env.appUrl}/api/cron?secret=…</code> every 2–5 minutes (Vercel cron, Railway cron, or GitHub Actions).</p>
            </div>
          )}
        </div>

        <div className="card space-y-3">
          <div className="flex items-center justify-between"><h2 className="font-semibold">Uber Eats Marketplace</h2>{!uberConfigured() ? <Badge>keys not set</Badge> : uberRow ? <Badge tone="good">linked · {uberEnv().env}</Badge> : <Badge tone="info">{uberEnv().env} · not linked</Badge>}</div>
          <p className="text-xs text-[#6b7280]">Direct integration: Uber posts each order to <code>/api/webhooks/uber</code>; the system fetches it, files it under Uber Eats for the linked store and accepts it within Uber's window. Sandbox until Uber whitelists production scopes.</p>
          {!uberConfigured() && <p className="text-sm text-amber-800">Add <code>UBER_CLIENT_ID</code> and <code>UBER_CLIENT_SECRET</code> (and <code>UBER_WEBHOOK_SECRET</code>) in Railway to enable.</p>}
          {uberError && <p className="text-sm text-red-700">Uber API: {uberError}</p>}
          {uberConfigured() && !uberError && (
            <form action={mapUberStoreAction} className="space-y-2">
              <input type="hidden" name="locationId" value={active.id} />
              <div>
                <label className="label">Uber store for {active.name}</label>
                <select name="storeId" className="input" defaultValue={uberCfg.storeId ?? ""}>
                  <option value="">— not linked —</option>
                  {uberStores.map((st) => <option key={st.store_id} value={st.store_id}>{st.name}{st.location?.address ? ` · ${st.location.address}` : ""} ({st.store_id.slice(0, 8)}…)</option>)}
                  {uberCfg.storeId && !uberStores.some((st) => st.store_id === uberCfg.storeId) && <option value={uberCfg.storeId}>{uberCfg.storeName ?? uberCfg.storeId} (saved)</option>}
                </select>
                {uberStores.length === 0 && <p className="text-xs text-[#6b7280] mt-1">No stores visible to the app yet. In sandbox, create one under Test Entities on the Uber developer dashboard; in production, stores appear after provisioning.</p>}
              </div>
              <input type="hidden" name="storeName" value="" />
              <button className="btn-secondary btn-sm">Save link</button>
            </form>
          )}
          {uberRow && (
            <form action={setUberAutoAccept} className="flex items-center gap-2 text-sm border-t border-[var(--line)] pt-3">
              <input type="hidden" name="locationId" value={active.id} />
              <label className="flex items-center gap-2"><input type="checkbox" name="autoAccept" defaultChecked={uberCfg.autoAccept !== "false"} /> Accept new Uber Eats orders automatically</label>
              <button className="btn-secondary btn-sm ml-auto">Save</button>
            </form>
          )}
          {uberEvents.length > 0 && (
            <div className="border-t border-[var(--line)] pt-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#9ca3af] mb-1">Recent Uber events</div>
              <ul className="text-xs space-y-1">
                {uberEvents.map((e) => <li key={e.id} className="flex gap-2"><span className="text-[#6b7280] whitespace-nowrap">{fmtDateTime(e.receivedAt)}</span><span className="font-mono">{e.eventType}</span>{!e.verified && <Badge tone="warn">unverified</Badge>}{e.processedAt ? <Badge tone="good">done</Badge> : e.error ? <Badge tone="bad">{e.error.slice(0, 60)}</Badge> : <Badge tone="info">queued</Badge>}</li>)}
              </ul>
            </div>
          )}
          <ul className="text-xs text-[#6b7280] space-y-1 border-t border-[var(--line)] pt-3">
            <li><Badge tone="info">planned</Badge> DoorDash Marketplace API (application pending) — statements by email meanwhile</li>
            <li><Badge tone="info">planned</Badge> SkipTheDishes — statements by email</li>
          </ul>
        </div>

        {canApi && (
          <>
            <form action={createApiClient} className="card space-y-3">
              <h2 className="font-semibold">API clients (App Thru, Vlink, TiffinGo)</h2>
              <input type="hidden" name="brandId" value={active.brandId} />
              <div className="grid grid-cols-2 gap-2">
                <div><label className="label">Name</label><input name="name" className="input" placeholder="App Thru production" required /></div>
                <div><label className="label">Channel</label><select name="channel" className="input"><option value="app_thru">App Thru</option><option value="vlink">Vlink</option><option value="tiffingo">TiffinGo</option><option value="other">Other / aggregator</option></select></div>
              </div>
              <div><label className="label">Webhook URL (order status events)</label><input name="webhookUrl" className="input" placeholder="https://api.appthru.ca/webhooks/chaibar" /></div>
              <div><label className="label">Limit to stores (none = all)</label><div className="flex flex-wrap gap-2 text-sm">{viewer.locations.filter((l) => l.brandId === active.brandId).map((l) => <label key={l.id} className="flex items-center gap-1"><input type="checkbox" name="locationIds" value={l.id} />{l.name}</label>)}</div></div>
              <button className="btn-primary">Create credentials</button>
            </form>
            <div className="card overflow-x-auto">
              <h2 className="font-semibold mb-2">Credentials</h2>
              <table className="table">
                <thead><tr><th>Name</th><th>Channel</th><th>Key ID</th><th>Secret</th><th>Webhook</th><th>Last used</th><th></th></tr></thead>
                <tbody>
                  {clients.map((c) => (
                    <tr key={c.id} className={c.active ? "" : "opacity-50"}>
                      <td>{c.name}</td><td>{CHANNEL_LABEL[c.channel]}</td><td><code className="text-xs">{c.keyId}</code></td>
                      <td><code className="text-xs">{viewer.isOwner || viewer.isFranchisor ? c.secret : `••••${c.secretHint}`}</code></td>
                      <td className="text-xs">{c.webhookUrl ?? "—"}</td><td className="text-xs">{c.lastUsedAt ? fmtDateTime(c.lastUsedAt) : "never"}</td>
                      <td>{c.active && <form action={revokeApiClient}><input type="hidden" name="id" value={c.id} /><button className="btn-secondary btn-sm">Revoke</button></form>}</td>
                    </tr>
                  ))}
                  {clients.length === 0 && <tr><td colSpan={7} className="text-[#6b7280]">No API clients yet.</td></tr>}
                </tbody>
              </table>
              <details className="mt-3 text-xs text-[#6b7280]"><summary className="cursor-pointer">How App Thru signs a request</summary>
                <pre className="mt-2 whitespace-pre-wrap">{`ts = unix seconds
sig = HMAC_SHA256(secret, ts + "." + rawBody)   // GET: rawBody = ""
headers: X-Api-Key: <keyId>, X-Timestamp: ts, X-Signature: sig
POST ${env.appUrl}/api/v1/orders        (see spec for the body)
GET  ${env.appUrl}/api/v1/menu?location_id=...
GET  ${env.appUrl}/api/v1/orders?location_id=...&since=ISO&status=received,accepted
POST ${env.appUrl}/api/v1/orders/{id}/status   {"status":"ready"}
Webhooks out: X-Chaibar-Signature = HMAC_SHA256(secret, body), events order.received … order.refunded`}</pre>
              </details>
            </div>
            <div className="card overflow-x-auto lg:col-span-2">
              <h2 className="font-semibold mb-2">Recent webhook deliveries</h2>
              <table className="table"><thead><tr><th>When</th><th>Event</th><th>URL</th><th>Attempts</th><th>Status</th></tr></thead>
                <tbody>{deliveries.map((d) => <tr key={d.id}><td className="text-xs">{fmtDateTime(d.createdAt)}</td><td>{d.event}</td><td className="text-xs">{d.url}</td><td>{d.attempts}</td><td>{d.deliveredAt ? <Badge tone="good">delivered</Badge> : <Badge tone="warn">{d.lastError ?? "pending"}</Badge>}</td></tr>)}{deliveries.length === 0 && <tr><td colSpan={5} className="text-[#6b7280]">None yet.</td></tr>}</tbody></table>
            </div>
          </>
        )}
      </div>
    </Shell>
  );
}

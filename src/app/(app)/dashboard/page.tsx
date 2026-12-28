import Link from "next/link";
import { requireViewer, pickLocation, canManage, RoleRank } from "@/lib/access";
import { Shell, PageTitle, Badge } from "@/components/shell";
import { locationHealth } from "@/lib/queries";
import { todayForLocation, CHANNEL_LABEL, posFeedStates, feedLabel } from "@/lib/today";
import { fmtTime, money } from "@/lib/dates";
import { ISSUE_STATUS_LABEL } from "@/lib/issues";
import { AutoRefresh } from "@/components/auto-refresh";

export default async function Today({ searchParams }: { searchParams: Promise<{ location?: string }> }) {
  const viewer = await requireViewer();
  const { location } = await searchParams;
  const active = pickLocation(viewer, location);
  if (!active) {
    return (
      <Shell viewer={viewer} locationId={null}>
        <PageTitle title="Today" subtitle="You're not on a store yet. Ask your manager to add you." />
      </Shell>
    );
  }
  const manages = canManage(viewer, active.id);
  const others = viewer.locations.filter((l) => l.id !== active.id && RoleRank[l.role] >= RoleRank.manager);
  const [t, health, feeds] = await Promise.all([
    todayForLocation(active.id),
    others.length ? locationHealth(others.map((l) => l.id)) : Promise.resolve({}),
    posFeedStates([active.id, ...others.map((l) => l.id)]),
  ]);
  const feed = feeds[active.id];
  const hasPos = feed.state !== "disconnected";
  const pos = new Set(Object.entries(feeds).filter(([, f]) => f.state !== "disconnected").map(([id]) => id));
  const now = new Date();
  const q = `?location=${active.id}`;
  const dayLabel = now.toLocaleDateString("en-CA", { weekday: "long", day: "numeric", month: "long" });
  const vsYesterday = t.yesterday.n && t.totalOrders ? Math.round(((t.totalOrders - t.yesterday.n) / t.yesterday.n) * 100) : null;
  const peakHour = t.byHour.reduce<{ hour: number; n: number } | null>((best, h) => (!best || h.n > best.n ? h : best), null);
  const unpublished = t.shifts.filter((s) => s.status === "draft").length;
  const scheduledNow = t.shifts.filter((s) => s.startsAt <= now && s.endsAt > now);
  const onFloorIds = new Set(t.onFloor.map((p) => p.userId));
  const missing = scheduledNow.filter((s) => s.userId && !onFloorIds.has(s.userId));
  const maxHour = Math.max(1, ...t.byHour.map((h) => h.n));

  return (
    <Shell viewer={viewer} locationId={active.id}>
      <AutoRefresh seconds={60} />
      <PageTitle
        title={active.name}
        subtitle={<>{dayLabel} · open {fmtClock(active.opensAt)} – {fmtClock(active.closesAt)}{active.status !== "open" && <> · <Badge tone="info">{active.status.replace("_", "-")}</Badge></>} · <span className={feed.state === "live" ? "text-green-700" : "text-amber-700"}>{feedLabel(feed)}</span></>}
        actions={manages ? <div className="flex gap-2"><Link href={`/schedule${q}`} className="btn-secondary btn-sm">Schedule</Link><Link href={`/orders${q}`} className="btn-primary btn-sm">Orders</Link></div> : undefined}
      />

      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4 mb-6">
        {hasPos || t.totalOrders > 0 ? (
          <Tile label="Sales today" value={money(t.totalCents)} sub={`${t.totalOrders} orders${vsYesterday != null ? ` · ${vsYesterday >= 0 ? "+" : ""}${vsYesterday}% vs yesterday at this time` : ""}`} />
        ) : (
          <Tile label="Sales today" value="Data unavailable" small sub="no POS connected" tone="warn" href={manages ? `/integrations${q}` : undefined} />
        )}
        <Tile label="Live orders" value={String(t.liveOrders)} tone={t.liveOrders > 8 ? "warn" : undefined} sub={peakHour ? `busiest hour so far ${fmtHour(peakHour.hour)} (${peakHour.n})` : "no orders yet"} />
        <Tile label="On the floor" value={String(t.onFloor.length)} sub={missing.length ? `${missing.length} scheduled, not clocked in` : scheduledNow.length ? `${scheduledNow.length} scheduled now` : "nobody scheduled right now"} tone={missing.length ? "warn" : undefined} />
        <Tile label="Open problems" value={String(t.problems.length)} tone={t.problems.some((p) => p.priority === "urgent") ? "bad" : t.problems.length ? "warn" : undefined} sub={t.problems.some((p) => p.priority === "urgent") ? "one is urgent" : "all under control"} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="card lg:col-span-2">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="font-semibold">Orders by hour</h2>
            <span className="text-[12px] text-[#6b7280]">business day from 5 a.m.</span>
          </div>
          {!hasPos && t.byHour.length === 0 ? (
            <p className="text-sm text-amber-800">Data unavailable — this store has no POS feed yet.{manages && <> <Link className="underline" href={`/integrations${q}`}>Connect Clover</Link>.</>}</p>
          ) : t.byHour.length === 0 ? (
            <p className="text-sm text-[#6b7280]">Nothing yet today.</p>
          ) : (
            <div className="flex items-end gap-1 h-28">
              {hours(t.range.start, now).map((h) => {
                const n = t.byHour.find((x) => x.hour === h)?.n ?? 0;
                return (
                  <div key={h} className="flex-1 flex flex-col items-center gap-1" title={`${fmtHour(h)}: ${n}`}>
                    <div className="w-full rounded-sm bg-[#111827]" style={{ height: `${Math.max(2, (n / maxHour) * 88)}px`, opacity: n ? 1 : 0.15 }} />
                    <div className="text-[10px] text-[#9ca3af]">{h % 3 === 0 ? fmtHour(h) : ""}</div>
                  </div>
                );
              })}
            </div>
          )}
          <h3 className="font-semibold text-sm mt-5 mb-2">By channel</h3>
          {t.channels.length === 0 ? (
            <p className="text-sm text-[#6b7280]">—</p>
          ) : (
            <ul className="text-sm divide-y divide-[#f3f4f6]">
              {t.channels.map((c) => (
                <li key={c.channel} className="flex items-center justify-between py-1.5">
                  <span>{CHANNEL_LABEL[c.channel] ?? c.channel}</span>
                  <span className="text-[#6b7280]">{c.n} · <span className="text-[#111827] font-medium">{money(c.netCents)}</span></span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-[12px] text-[#9ca3af] mt-3">Uber Eats, DoorDash and Skip appear here once their feeds are connected; until then this is Clover and App Thru.</p>
        </section>

        <section className="card">
          <h2 className="font-semibold mb-3">On the floor now</h2>
          {t.onFloor.length === 0 ? (
            <p className="text-sm text-[#6b7280]">Nobody clocked in.</p>
          ) : (
            <ul className="text-sm space-y-2">
              {t.onFloor.map((p) => (
                <li key={p.userId} className="flex justify-between gap-2">
                  <span className="font-medium truncate">{p.name}</span>
                  <span className="text-[#6b7280] whitespace-nowrap">{p.position ?? ""} · since {fmtTime(p.since)}</span>
                </li>
              ))}
            </ul>
          )}
          {missing.length > 0 && (
            <div className="mt-3 rounded-lg bg-amber-50 text-amber-900 text-[13px] px-3 py-2">
              Scheduled but not clocked in: {missing.map((s) => s.user?.name).filter(Boolean).join(", ")}
            </div>
          )}

          <h2 className="font-semibold mt-6 mb-3">Today&apos;s shifts {unpublished > 0 && manages && <Badge tone="info">{unpublished} unpublished</Badge>}</h2>
          {t.shifts.length === 0 ? (
            <p className="text-sm text-[#6b7280]">No shifts entered for today.{manages && <> <Link className="underline" href={`/schedule${q}`}>Add shifts</Link>.</>}</p>
          ) : (
            <ul className="text-sm space-y-1.5">
              {t.shifts.map((s) => (
                <li key={s.id} className="flex justify-between gap-2">
                  <span className="truncate">{s.user?.name ?? <span className="text-amber-700">Open shift</span>}{s.position === "lead" && <Badge tone="neutral">shift manager</Badge>}</span>
                  <span className="text-[#6b7280] whitespace-nowrap">{fmtTime(s.startsAt)}–{fmtTime(s.endsAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {manages && (
          <section className="card lg:col-span-3">
            <div className="flex items-baseline justify-between mb-3">
              <h2 className="font-semibold">Open problems</h2>
              <Link href={`/issues${q}`} className="text-[13px] underline">All problems</Link>
            </div>
            {t.problems.length === 0 ? (
              <p className="text-sm text-[#6b7280]">Nothing open. Staff report problems from the app; they land here.</p>
            ) : (
              <ul className="text-sm divide-y divide-[#f3f4f6]">
                {t.problems.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 py-2">
                    {p.priority === "urgent" ? <Badge tone="bad">urgent</Badge> : <Badge tone="neutral">{p.category}</Badge>}
                    <span className="font-medium truncate">{p.title}</span>
                    <span className="ml-auto text-[#6b7280] whitespace-nowrap">{ISSUE_STATUS_LABEL[p.status]} · {p.reporter?.name ?? "—"}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      {others.length > 0 && (
        <section className="mt-6">
          <h2 className="font-semibold mb-3 text-[15px]">Other stores</h2>
          <div className="grid gap-3 md:grid-cols-3">
            {others.map((l) => {
              const h = (health as Record<string, { todayGrossCents: number; todayOrders: number; liveOrders: number; clockedInNow: number; openShifts: number }>)[l.id];
              return (
                <Link key={l.id} href={`/dashboard?location=${l.id}`} className="card !p-4 hover:border-[#9ca3af]">
                  <div className="flex items-baseline justify-between">
                    <span className="font-medium">{l.name}</span>
                    {l.status !== "open" && <Badge tone="info">{l.status.replace("_", "-")}</Badge>}
                  </div>
                  <div className="text-[13px] text-[#6b7280] mt-1">{pos.has(l.id) || (h?.todayOrders ?? 0) > 0 ? `${money(h?.todayGrossCents ?? 0)} · ${h?.todayOrders ?? 0} orders` : <span className="text-amber-800">Sales: data unavailable</span>} · {h?.clockedInNow ?? 0} on floor{h?.liveOrders ? ` · ${h.liveOrders} live` : ""}{h?.openShifts ? ` · ${h.openShifts} open shifts` : ""}</div>
                </Link>
              );
            })}
          </div>
        </section>
      )}
    </Shell>
  );
}

function Tile({ label, value, sub, tone, small, href }: { label: string; value: string; sub?: string; tone?: "warn" | "bad"; small?: boolean; href?: string }) {
  const color = tone === "bad" ? "text-red-700" : tone === "warn" ? "text-amber-700" : "text-[#111827]";
  const body = (
    <>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]">{label}</div>
      <div className={`${small ? "text-[17px]" : "text-[26px]"} font-semibold tracking-tight leading-tight mt-1 ${color}`}>{value}</div>
      {sub && <div className="text-[12px] text-[#6b7280] mt-0.5">{sub}</div>}
    </>
  );
  return href ? <Link href={href} className="card !p-4 hover:border-[#9ca3af]">{body}</Link> : <div className="card !p-4">{body}</div>;
}

function fmtClock(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  const x = h % 12 === 0 ? 12 : h % 12;
  return `${x}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
}

function fmtHour(h: number) {
  const x = h % 12 === 0 ? 12 : h % 12;
  return `${x}${h < 12 ? "am" : "pm"}`;
}

/** Hours from the business-day start up to now, as 0–23 labels (wraps past midnight). */
function hours(start: Date, now: Date) {
  const out: number[] = [];
  const d = new Date(start);
  while (d <= now && out.length < 24) {
    out.push(d.getHours());
    d.setHours(d.getHours() + 1);
  }
  return out;
}

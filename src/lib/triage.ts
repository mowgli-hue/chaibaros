/**
 * Triage: turn mailbox messages into Actions — the things a person must do.
 *
 * With ANTHROPIC_API_KEY set, a model reads each message (subject, sender, store guess, text) and returns
 * structured actions: what happened, what to do, a reply draft when one is warranted, urgency, a dedupe key.
 * Without a key, rule-based triage covers the known shapes (failed payouts, invoices, overdue notices) so the
 * Actions page is never empty.
 *
 * Reminder emails about the same bill or the same failed payout fold into one action (dedupe_key), which
 * counts occurrences instead of multiplying rows.
 */
import Anthropic from "@anthropic-ai/sdk";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { actionItems, inboxMessages, locations, type InboxMessage } from "@/db/schema";

export type TriagedAction = {
  dedupe_key: string;
  kind: "bill" | "payout_failed" | "money_in" | "notice" | "review" | "complaint" | "supplier" | "legal" | "info";
  urgency: "now" | "week" | "fyi";
  title: string;
  detail: string;
  suggested_action: string;
  suggested_reply?: string | null;
  counterparty?: string | null;
  amount_cents?: number | null;
  due_date?: string | null;
  store?: string | null;
  no_action?: boolean;
};

const MODEL = process.env.TRIAGE_MODEL ?? "claude-sonnet-5-5";
export function triageConfigured() { return Boolean(process.env.ANTHROPIC_API_KEY); }

const SYSTEM = `You are the operations agent for The Chai Bar, a group of chai cafés in Metro Vancouver run by the owner (Mowgli / Navdeep) with store managers. You read the business mailbox and tell the owner what is going on and exactly what to do, briefly, like a sharp chief of staff.

Rules:
- Output one action per real-world item. A reminder about the same bill or the same failed payout is the SAME item: give it the same dedupe_key (e.g. "invoice:franchisor:2737", "payout_failed:doordash:white-rock", "landlord:plaza102:milk-crates").
- Payroll, wages, pay statements and transfers to individual employees are NOT your business: return no_action=true for them.
- Marketing newsletters, platform tips and promotions: no_action=true unless money or account access is at stake.
- Customer reviews: kind "review", urgency fyi, no reply draft (replies are handled elsewhere) unless it is a complaint needing a manager (then kind "complaint", urgency week, with a short, warm reply draft in the owner's voice).
- Bills/invoices: kind "bill", title "<Vendor> $<amount> — <what>", due date if stated, suggested_action = pay / check / dispute with the reason. If the email says overdue or past due, urgency now.
- Failed payouts or account/banking problems: kind "payout_failed" or "notice", urgency now, suggested_action = the exact fix (which portal, which page).
- Landlord, city, legal, insurance, licensing: kind "legal", urgency week or now, and a reply draft when the email asks for a response.
- Suggested replies: plain, polite, 2–5 sentences, signed "The Chai Bar", no placeholders except [date] where a date must be chosen.
- Amounts in cents (CAD). Store names: King George Blvd, Scott Road (Delta), White Rock, Kings Cross — use the one the email is about, else null.
- Be specific, never vague. Never invent facts not in the email.`;

const locIdByName = async () => {
  const locs = await db.select({ id: locations.id, name: locations.name }).from(locations);
  return (name: string | null | undefined) => {
    if (!name) return null;
    const n = name.toLowerCase();
    return locs.find((l) => l.name.toLowerCase() === n)?.id ?? locs.find((l) => n.includes(l.name.toLowerCase().split(" ")[0]))?.id ?? null;
  };
};

function fallbackTriage(m: InboxMessage, storeName: string | null): TriagedAction[] {
  const subj = m.subject ?? "";
  const p = (m.parsed ?? {}) as Record<string, unknown>;
  const money = m.amountCents != null ? `$${(m.amountCents / 100).toLocaleString("en-CA", { minimumFractionDigits: 2 })}` : "";
  const store = storeName ?? null;
  switch (m.kind) {
    case "doordash_payout":
      if (p.failed) return [{ dedupe_key: `payout_failed:doordash:${(store ?? "unknown").toLowerCase().replace(/\W+/g, "-")}`, kind: "payout_failed", urgency: "now", title: `DoorDash can't deposit ${store ?? "a store"}'s payouts`, detail: `DoorDash is emailing "update your direct deposit information"; every payout since is held until the bank details are fixed. The amount shown is the total of the failed payouts seen so far.`, suggested_action: "DoorDash Merchant Portal → Settings → Bank account for this store → re-enter the account; DoorDash then retries the failed payouts.", counterparty: "DoorDash", amount_cents: m.amountCents, store }];
      return [{ dedupe_key: `payout:doordash:${m.id}`, kind: "money_in", urgency: "fyi", title: `DoorDash payout ${money}`, detail: subj, suggested_action: "Nothing — reconcile against the bank deposit.", counterparty: "DoorDash", amount_cents: m.amountCents, store }];
    case "uber_statement":
    case "skip_statement":
      return [{ dedupe_key: `statement:${m.kind}:${m.id}`, kind: "money_in", urgency: "fyi", title: `${m.kind === "uber_statement" ? "Uber Eats" : "Skip"} statement ${money}`.trim(), detail: subj, suggested_action: "Nothing — feeds channel profit.", counterparty: m.counterparty, amount_cents: m.amountCents, store }];
    case "invoice": {
      const vendor = (m.counterparty ?? m.fromName ?? m.fromAddress ?? "Vendor").replace(/\s+/g, " ").trim();
      const num = (p.invoiceNumber as string | null) ?? null;
      const overdue = /overdue|past due|reminder|is due/i.test(subj);
      return [{ dedupe_key: `invoice:${vendor.toLowerCase().replace(/\W+/g, "-")}:${num ?? m.amountCents ?? m.id}`, kind: "bill", urgency: overdue ? "now" : "week", title: `${vendor}${money ? ` ${money}` : ""}${num ? ` — invoice ${num}` : ""}`, detail: subj + (overdue ? " (vendor says overdue)" : ""), suggested_action: overdue ? "Pay now or reply with a payment date; check it isn't already paid by e-Transfer." : "Schedule payment by the due date; confirm the store and company it belongs to.", counterparty: vendor, amount_cents: m.amountCents, due_date: (p.dueDate as string | null) ?? null, store }];
    }
    case "etransfer_in":
      return [{ dedupe_key: `etransfer_in:${m.id}`, kind: "money_in", urgency: "fyi", title: `Received ${money} from ${m.counterparty ?? "someone"}`, detail: subj, suggested_action: "Nothing — match to an invoice or sale.", counterparty: m.counterparty, amount_cents: m.amountCents, store }];
    case "etransfer_out":
      if (p.personal) return [{ dedupe_key: `skip:${m.id}`, kind: "info", urgency: "fyi", title: "", detail: "", suggested_action: "", no_action: true }];
      return [{ dedupe_key: `etransfer_out:${m.id}`, kind: "info", urgency: "fyi", title: `Paid ${money} to ${m.counterparty ?? "a vendor"}`, detail: subj, suggested_action: "Nothing — matches a bill.", counterparty: m.counterparty, amount_cents: m.amountCents, store }];
    case "review_alert":
      return [{ dedupe_key: `review:${m.id}`, kind: "review", urgency: "fyi", title: subj || "New review", detail: (m.textBody ?? "").slice(0, 300), suggested_action: "Replied automatically if 4–5★; a manager handles ≤3★.", store }];
    default:
      return [{ dedupe_key: `skip:${m.id}`, kind: "info", urgency: "fyi", title: "", detail: "", suggested_action: "", no_action: true }];
  }
}

async function modelTriage(batch: InboxMessage[], storeNames: Map<string, string | null>): Promise<Map<string, TriagedAction[]>> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const items = batch.map((m) => ({
    id: m.id,
    received_at: m.receivedAt.toISOString(),
    from: `${m.fromName ?? ""} <${m.fromAddress ?? ""}>`.trim(),
    subject: m.subject ?? "",
    store_guess: storeNames.get(m.id) ?? null,
    kind_guess: m.kind,
    amount_guess_cents: m.amountCents,
    attachments: m.attachments.map((a) => a.filename),
    text: (m.textBody ?? "").replace(/\s+/g, " ").slice(0, 2500),
  }));
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 4000,
    system: SYSTEM,
    tools: [{
      name: "record_actions",
      description: "Record the triage result for every message in the batch.",
      input_schema: {
        type: "object",
        properties: {
          results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                message_id: { type: "string" },
                actions: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      dedupe_key: { type: "string" },
                      kind: { type: "string", enum: ["bill", "payout_failed", "money_in", "notice", "review", "complaint", "supplier", "legal", "info"] },
                      urgency: { type: "string", enum: ["now", "week", "fyi"] },
                      title: { type: "string" },
                      detail: { type: "string" },
                      suggested_action: { type: "string" },
                      suggested_reply: { type: ["string", "null"] },
                      counterparty: { type: ["string", "null"] },
                      amount_cents: { type: ["integer", "null"] },
                      due_date: { type: ["string", "null"] },
                      store: { type: ["string", "null"] },
                      no_action: { type: "boolean" },
                    },
                    required: ["dedupe_key", "kind", "urgency", "title", "detail", "suggested_action"],
                  },
                },
              },
              required: ["message_id", "actions"],
            },
          },
        },
        required: ["results"],
      },
    }],
    tool_choice: { type: "tool", name: "record_actions" },
    messages: [{ role: "user", content: `Triage these ${items.length} messages. Today is ${new Date().toISOString().slice(0, 10)}.\n\n${JSON.stringify(items)}` }],
  });
  const use = res.content.find((c) => c.type === "tool_use") as { type: "tool_use"; input: { results: Array<{ message_id: string; actions: TriagedAction[] }> } } | undefined;
  const out = new Map<string, TriagedAction[]>();
  for (const r of use?.input.results ?? []) out.set(r.message_id, r.actions ?? []);
  return out;
}

async function upsertAction(a: TriagedAction, messageId: string, subject: string | null, when: Date, locId: string | null) {
  if (a.no_action || !a.title) return false;
  const existing = await db.query.actionItems.findFirst({ where: eq(actionItems.dedupeKey, a.dedupe_key) });
  if (existing) {
    const ids = Array.from(new Set([...(existing.sourceMessageIds ?? []), messageId]));
    await db.update(actionItems).set({
      occurrences: ids.length,
      sourceMessageIds: ids,
      lastSeenAt: when > existing.lastSeenAt ? when : existing.lastSeenAt,
      lastSubject: subject,
      // a newer reminder can raise urgency and refresh the amount/due date, never lower them
      urgency: a.urgency === "now" ? "now" : existing.urgency,
      // failed payouts add up; a bill keeps its (latest) amount
      amountCents: a.kind === "payout_failed" ? (existing.amountCents ?? 0) + (a.amount_cents ?? 0) : a.amount_cents ?? existing.amountCents,
      dueDate: a.due_date ?? existing.dueDate,
      detail: existing.detail ?? a.detail,
      suggestedReply: existing.suggestedReply ?? a.suggested_reply ?? null,
      // re-open a dismissed/done item if it comes back after resolution
      status: existing.status === "done" && when > (existing.resolvedAt ?? existing.lastSeenAt) ? "open" : existing.status,
    }).where(eq(actionItems.id, existing.id));
    return false;
  }
  await db.insert(actionItems).values({
    dedupeKey: a.dedupe_key, kind: a.kind, urgency: a.urgency, title: a.title.slice(0, 200), detail: a.detail, suggestedAction: a.suggested_action, suggestedReply: a.suggested_reply ?? null,
    counterparty: a.counterparty ?? null, amountCents: a.amount_cents ?? null, dueDate: a.due_date ?? null, locationId: locId, sourceMessageIds: [messageId], lastSubject: subject, firstSeenAt: when, lastSeenAt: when,
  }).onConflictDoNothing();
  return true;
}

/** Triage a batch of not-yet-processed messages into actions. Oldest first so dedupe keys form naturally. */
export async function triagePending(limit = 25) {
  const out = { triaged: 0, actionsCreated: 0, mode: triageConfigured() ? "model" : "rules", error: undefined as string | undefined };
  const pending = await db.select().from(inboxMessages).where(isNull(inboxMessages.processedAt)).orderBy(asc(inboxMessages.receivedAt)).limit(limit);
  if (!pending.length) return out;
  const locs = await db.select({ id: locations.id, name: locations.name }).from(locations);
  const nameById = new Map(locs.map((l) => [l.id, l.name]));
  const storeNames = new Map(pending.map((m) => [m.id, m.locationId ? nameById.get(m.locationId) ?? null : null]));
  const toLoc = await locIdByName();

  let results: Map<string, TriagedAction[]>;
  if (triageConfigured()) {
    try { results = await modelTriage(pending, storeNames); }
    catch (e) { out.error = e instanceof Error ? e.message : String(e); results = new Map(); }
  } else results = new Map();

  for (const m of pending) {
    const acts = results.get(m.id) ?? fallbackTriage(m, storeNames.get(m.id) ?? null);
    for (const a of acts) {
      const locId = (a.store ? toLoc(a.store) : null) ?? m.locationId ?? null;
      if (await upsertAction(a, m.id, m.subject, m.receivedAt, locId)) out.actionsCreated++;
    }
    await db.update(inboxMessages).set({ processedAt: new Date() }).where(eq(inboxMessages.id, m.id));
    out.triaged++;
  }
  return out;
}

/** Reset triage so improved rules/model re-run over everything (keeps resolved actions resolved). */
export async function resetTriage() {
  await db.update(inboxMessages).set({ processedAt: null });
  await db.delete(actionItems).where(and(eq(actionItems.status, "open"), sql`true`));
}

export async function openActions(locationIds?: string[]) {
  const rows = await db.query.actionItems.findMany({
    where: and(inArray(actionItems.status, ["open", "snoozed"]), ...(locationIds?.length ? [sql`(${actionItems.locationId} is null or ${actionItems.locationId} = any(${locationIds}))`] : [])),
    orderBy: (a, { desc }) => [desc(a.lastSeenAt)],
    limit: 300,
  });
  const now = Date.now();
  return rows.filter((r) => r.status === "open" || (r.snoozedUntil && r.snoozedUntil.getTime() <= now));
}

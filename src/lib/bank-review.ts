/**
 * Outgoing-payments review — "why did this money leave the account?"
 *
 * Every debit on a bank statement must end up either explained (a category + who it went to, by rule or by the
 * owner's answer) or sitting on the Actions board as a question for the owner. e-Transfers, cheques and bank
 * drafts are never guessed: they are grouped per payee and asked. Franchisor pre-authorised debits are matched
 * against the franchisor's invoices in the mailbox; anything that doesn't reconcile becomes a card with the
 * "send us a statement of account" email ready.
 *
 * The owner's answer becomes a rule, so the same payee is explained automatically next month.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { actionItems, bankAccounts, bankRules, bankTransactions, inboxMessages, locations, type BankCategory } from "@/db/schema";
import { money } from "@/lib/dates";
import { CATEGORY_LABEL, recategorizeAccount } from "@/lib/bank";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const fmtDay = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-CA", { month: "short", day: "numeric" });

async function upsert(key: string, kind: string, data: Partial<typeof actionItems.$inferInsert> & { title: string; urgency: string }) {
  const existing = await db.query.actionItems.findFirst({ where: eq(actionItems.dedupeKey, key) });
  if (existing) {
    if (existing.status === "dismissed") return;
    // Owner already answered → stays done unless the amount/count grew (new transactions for the same payee).
    const grew = (data.amountCents ?? 0) !== (existing.amountCents ?? 0) || (data.occurrences ?? 1) > existing.occurrences;
    await db.update(actionItems).set({ ...data, lastSeenAt: new Date(), status: existing.status === "done" && grew ? "open" : existing.status }).where(eq(actionItems.id, existing.id));
  } else await db.insert(actionItems).values({ dedupeKey: key, kind, ...data }).onConflictDoNothing();
}

/** Build / refresh the questions for every unexplained debit across the owner's accounts. */
export async function syncBankQueries(organizationIds: string[]) {
  if (!organizationIds.length) return { questions: 0 };
  const accts = await db.select().from(bankAccounts).where(inArray(bankAccounts.organizationId, organizationIds));
  if (!accts.length) return { questions: 0 };
  const acctById = new Map(accts.map((a) => [a.id, a]));
  const locs = await db.select({ id: locations.id, organizationId: locations.organizationId, name: locations.name }).from(locations).where(inArray(locations.organizationId, organizationIds));
  const keep = new Set<string>();

  const tx = await db.select().from(bankTransactions).where(and(inArray(bankTransactions.accountId, accts.map((a) => a.id)), sql`${bankTransactions.amountCents} < 0`, eq(bankTransactions.reviewed, false)));

  // ---- 1. Unexplained debits, grouped per payee -------------------------------------------------------------
  const unexplained = tx.filter((t) => t.category === "uncategorized");
  const groups = new Map<string, typeof unexplained>();
  for (const t of unexplained) {
    const org = acctById.get(t.accountId)!.organizationId;
    const payee = t.counterparty ?? "Unknown payee";
    const single = /^cheque #|^bank draft$/i.test(payee); // one card per cheque / draft
    const key = single ? `bankq:${org}:tx:${t.id}` : `bankq:${org}:payee:${slug(payee)}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const small = new Map<string, Array<{ payee: string; total: number; n: number; ids: string[] }>>(); // < $500 per payee → one rollup card per entity
  for (const [key, items] of groups) {
    const org = acctById.get(items[0].accountId)!.organizationId;
    const payee = items[0].counterparty ?? "Unknown payee";
    const total = items.reduce((s, t) => s + t.amountCents, 0);
    if (-total < 100_000 && !/^bank draft$/i.test(payee)) { small.set(org, [...(small.get(org) ?? []), { payee, total, n: items.length, ids: items.map((t) => t.id) }]); continue; }
    keep.add(key);
    const sorted = [...items].sort((a, b) => a.date.localeCompare(b.date));
    const isCheque = /^cheque #/i.test(payee), isDraft = /^bank draft$/i.test(payee);
    const method = isCheque ? "cheque" : isDraft ? "bank draft" : /etrnsfr|e-?transfer/i.test(items[0].description) ? "e-Transfer" : /\[op\]/i.test(items[0].description) ? "online purchase" : "debit";
    // Same payee, same amount, within 7 days → possible double payment.
    const dupes: string[] = [];
    for (let i = 1; i < sorted.length; i++) for (let j = Math.max(0, i - 4); j < i; j++) if (sorted[i].amountCents === sorted[j].amountCents && daysBetween(sorted[j].date, sorted[i].date) <= 7) dupes.push(`${money(-sorted[i].amountCents)} on ${fmtDay(sorted[j].date)} and again ${fmtDay(sorted[i].date)}`);
    const list = sorted.slice(-8).map((t) => `${fmtDay(t.date)} ${money(-t.amountCents)}`).join(" · ");
    const title = items.length === 1
      ? `${isCheque || isDraft ? payee : `${money(-total)} ${method} to ${payee}`}${isCheque || isDraft ? ` for ${money(-total)}` : ""} — what was it for?`
      : `${items.length} ${method}s to ${payee}, ${money(-total)} — who is this and what for?`;
    const detail = `${sorted.length > 8 ? `Last 8 of ${sorted.length}: ` : ""}${list}${dupes.length ? `. ⚠ Possible double payment: ${dupes.join("; ")}` : ""}`;
    const urgency = dupes.length || -total >= 2_500_000 ? "now" : -total >= 500_000 ? "now" : "week";
    await upsert(key, "bank_query", { title, detail, urgency, counterparty: payee, amountCents: -total, occurrences: items.length, suggestedAction: dupes.length ? "Check whether this was paid twice before answering; if it was, ask the payee for the refund." : "Answer below (what it is, which store). It becomes a rule, so next month this payee is explained automatically.", locationId: null, sourceMessageIds: items.map((t) => `tx:${t.id}`), lastSeenAt: new Date() });
  }
  for (const [org, list] of small) {
    const key = `bankq:${org}:small`;
    keep.add(key);
    const total = list.reduce((s, x) => s + x.total, 0);
    const names = list.sort((a, b) => a.total - b.total).map((x) => `${x.payee} ${money(-x.total)}${x.n > 1 ? ` (${x.n}×)` : ""}`);
    await upsert(key, "bank_query", { title: `${list.length} small payees under $1,000 each, ${money(-total)} together — tick off the ones that are not ours`, detail: names.slice(0, 30).join(" · ") + (names.length > 30 ? ` · +${names.length - 30} more` : ""), urgency: "fyi", counterparty: null, amountCents: -total, occurrences: list.length, suggestedAction: "Mostly tips, small supplies and staff top-ups. Explain them one by one on Bank → Transactions (each answer becomes a rule); anything you don't recognise, ask the store manager the same day.", sourceMessageIds: list.flatMap((x) => x.ids.map((i) => `tx:${i}`)), lastSeenAt: new Date() });
  }

  // ---- 2. Franchisor debits ↔ franchisor invoices in the mailbox ------------------------------------------
  const franchisor = tx.filter((t) => t.category === "franchise_fees" && !t.matchRef);
  if (franchisor.length) {
    const invoicesRaw = await db.select().from(inboxMessages).where(and(eq(inboxMessages.kind, "invoice"), sql`(${inboxMessages.counterparty} ilike '%chai bar%' or ${inboxMessages.fromAddress} ilike '%chaibar%' or ${inboxMessages.subject} ilike '%chai bar%' or ${inboxMessages.subject} ilike '%royalt%' or ${inboxMessages.subject} ilike '%franchis%')`, sql`${inboxMessages.amountCents} is not null`)).orderBy(desc(inboxMessages.receivedAt));
    // Reminders repeat the original invoice: keep one row per invoice number (or per amount when no number was parsed).
    const seenInv = new Set<string>();
    const invoices = invoicesRaw.filter((i) => { const n = (i.parsed as Record<string, unknown>)?.invoiceNumber; const k = n && !/^reminder$/i.test(String(n)) ? `n:${String(n)}` : `a:${i.amountCents}`; if (seenInv.has(k)) return false; seenInv.add(k); return true; });
    const usedInv = new Set<string>();
    let pulled = 0, invoiced = 0;
    for (const t of franchisor.sort((a, b) => a.date.localeCompare(b.date))) {
      pulled += -t.amountCents;
      const from = shiftDay(t.date, -60), to = shiftDay(t.date, 3);
      const cands = invoices.filter((i) => !usedInv.has(i.id) && i.receivedAt.toISOString().slice(0, 10) >= from && i.receivedAt.toISOString().slice(0, 10) <= to);
      const match = findSubset(cands.map((c) => ({ id: c.id, cents: c.amountCents! })), -t.amountCents, 100);
      if (match) {
        match.forEach((m) => usedInv.add(m.id));
        await db.update(bankTransactions).set({ matchRef: `invoice:${match.map((m) => m.id).join(",")}`, matchDeltaCents: -t.amountCents - match.reduce((s, m) => s + m.cents, 0), reviewed: true, note: `Matches invoice${match.length > 1 ? "s" : ""} ${match.map((m) => invNo(cands.find((c) => c.id === m.id)!)).join(" + ")}` }).where(eq(bankTransactions.id, t.id));
        continue;
      }
      const org = acctById.get(t.accountId)!.organizationId;
      const key = `bankq:${org}:franchisor:${t.id}`;
      keep.add(key);
      const nearest = cands.slice(0, 4).map((c) => `${invNo(c)} ${money(c.amountCents!)} (${c.receivedAt.toLocaleDateString("en-CA", { month: "short", day: "numeric" })})`).join(", ");
      await upsert(key, "franchisor", {
        title: `Franchisor took ${money(-t.amountCents)} on ${fmtDay(t.date)} — no invoice in the mailbox adds up to it`,
        detail: `Pre-authorised debit "${t.description}". ${nearest ? `Invoices received in the 60 days before: ${nearest}. None equals the debit, alone or combined.` : "No franchisor invoice was received in the 60 days before this debit."}`,
        urgency: "now", counterparty: "The Chai Bar (franchisor)", amountCents: -t.amountCents, occurrences: 1, locationId: null, sourceMessageIds: [`tx:${t.id}`], lastSeenAt: new Date(),
        suggestedAction: "Do not accept \"we emailed it\" — ask for a statement of account that lists this debit with the invoice numbers behind it. Until it reconciles, treat the difference as owed back to you.",
        suggestedReply: `Hi,\n\nOn ${new Date(t.date + "T12:00:00Z").toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" })} a pre-authorised debit of ${money(-t.amountCents)} was taken from our account (reference: ${t.description.replace(/\s+/g, " ")}). We cannot match this amount to any invoice we have received${nearest ? ` — the invoices on file around that date are ${nearest}` : ""}.\n\nPlease send a statement of account showing, for this debit and each debit since September, the invoice number(s), the period, and the calculation (royalty %, ad fund, any other charge) that make up the amount. If any invoice was not sent to us, please resend it to this address.\n\nUntil we receive the statement, we consider the unmatched amount to be under dispute.\n\nThank you,\nThe Chai Bar — ${acctById.get(t.accountId)!.nickname}`,
      });
    }
    for (const i of invoices) invoiced += i.amountCents ?? 0;
    const org = acctById.get(franchisor[0].accountId)!.organizationId;
    const sumKey = `bankq:${org}:franchisor:summary`;
    const unmatchedCount = franchisor.filter((t) => keep.has(`bankq:${org}:franchisor:${t.id}`)).length;
    if (unmatchedCount) {
      keep.add(sumKey);
      await upsert(sumKey, "franchisor", { title: `Franchisor pulled ${money(pulled)} since ${fmtDay(franchisor[0].date)}; invoices in the mailbox total ${money(invoiced)} — ${unmatchedCount} of ${franchisor.length} debits don't reconcile`, detail: "Each debit that doesn't add up has its own card with the email ready. When the statement of account arrives, forward it to the mailbox and press Rebuild — matched debits close themselves.", urgency: "now", counterparty: "The Chai Bar (franchisor)", amountCents: pulled, occurrences: franchisor.length, suggestedAction: "Send the statement-of-account request once (any card's email covers all debits) and set a date by which you expect it.", lastSeenAt: new Date() });
    }
  }

  // ---- 3. Close questions whose transactions got explained (rule, answer, or franchisor match) --------------
  const open = await db.select({ id: actionItems.id, key: actionItems.dedupeKey }).from(actionItems).where(and(inArray(actionItems.kind, ["bank_query", "franchisor"]), inArray(actionItems.status, ["open", "snoozed"]), sql`${actionItems.dedupeKey} like 'bankq:%'`));
  for (const o of open) if (!keep.has(o.key)) await db.update(actionItems).set({ status: "done", resolvedAt: new Date() }).where(eq(actionItems.id, o.id));
  void locs;
  return { questions: keep.size };
}

/** The owner answered a question: category + what it's for (+ store). Becomes a rule for this payee. */
export async function explainPayee(opts: { organizationId: string; payee: string; txIds: string[]; category: BankCategory; note: string | null; locationId: string | null; makeRule: boolean; counterparty?: string | null }) {
  const { organizationId, payee, txIds, category, note, locationId, makeRule } = opts;
  const counterparty = (opts.counterparty ?? payee).trim();
  const accts = await db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.organizationId, organizationId));
  if (txIds.length) await db.update(bankTransactions).set({ category, counterparty, locationId, note, reviewed: true }).where(and(inArray(bankTransactions.id, txIds), inArray(bankTransactions.accountId, accts.map((a) => a.id))));
  if (makeRule && !/^cheque #|^bank draft$/i.test(payee)) {
    const pattern = escapeRegex(payee.toUpperCase());
    await db.insert(bankRules).values({ organizationId, pattern, category, counterparty, locationId, priority: 10 });
    for (const a of accts) await recategorizeAccount(a.id, true);
    // Rows the new rule now explains are reviewed too (the owner told us what this payee is).
    for (const a of accts) await db.update(bankTransactions).set({ reviewed: true, locationId: locationId ?? sql`${bankTransactions.locationId}` }).where(and(eq(bankTransactions.accountId, a.id), sql`upper(${bankTransactions.description}) ~ ${pattern}`, eq(bankTransactions.reviewed, false)));
  }
}

/** Owner-facing summary of where the money went, for the Bank page "Payments out" tab. */
export async function outgoingByPayee(organizationId: string, sinceDay: string) {
  const accts = await db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.organizationId, organizationId));
  if (!accts.length) return [];
  const rows = await db.select({ counterparty: bankTransactions.counterparty, category: bankTransactions.category, cents: sql<number>`sum(${bankTransactions.amountCents})::int`, n: sql<number>`count(*)::int`, unreviewed: sql<number>`sum(case when ${bankTransactions.reviewed} then 0 else 1 end)::int`, last: sql<string>`max(${bankTransactions.date})` })
    .from(bankTransactions).where(and(inArray(bankTransactions.accountId, accts.map((a) => a.id)), sql`${bankTransactions.amountCents} < 0`, gte(bankTransactions.date, sinceDay)))
    .groupBy(bankTransactions.counterparty, bankTransactions.category).orderBy(sql`sum(${bankTransactions.amountCents}) asc`);
  return rows.map((r) => ({ ...r, payee: r.counterparty ?? "(no payee)", label: CATEGORY_LABEL[r.category], explained: r.category !== "uncategorized" }));
}

/** Cards' transactions for the answer form. */
export async function transactionsForAction(sourceIds: string[]) {
  const ids = sourceIds.filter((s) => s.startsWith("tx:")).map((s) => s.slice(3));
  if (!ids.length) return [];
  return db.select({ id: bankTransactions.id, date: bankTransactions.date, amountCents: bankTransactions.amountCents, description: bankTransactions.description, accountId: bankTransactions.accountId }).from(bankTransactions).where(inArray(bankTransactions.id, ids)).orderBy(bankTransactions.date);
}

// ---- helpers ---------------------------------------------------------------------------------------------------
function invNo(m: typeof inboxMessages.$inferSelect) { const n = (m.parsed as Record<string, unknown>)?.invoiceNumber; return n && !/^reminder$/i.test(String(n)) ? `#${String(n)}` : "invoice (reminder)"; }
function shiftDay(day: string, n: number) { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(a: string, b: string) { return Math.round((new Date(b + "T12:00:00Z").getTime() - new Date(a + "T12:00:00Z").getTime()) / 86400000); }
function escapeRegex(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"); }
/** Subset of up to 3 invoices whose amounts sum to `target` within `tol` cents. */
function findSubset(items: Array<{ id: string; cents: number }>, target: number, tol: number) {
  const one = items.find((i) => Math.abs(i.cents - target) <= tol); if (one) return [one];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (Math.abs(items[i].cents + items[j].cents - target) <= tol) return [items[i], items[j]];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) for (let k = j + 1; k < items.length; k++) if (Math.abs(items[i].cents + items[j].cents + items[k].cents - target) <= tol) return [items[i], items[j], items[k]];
  return null;
}


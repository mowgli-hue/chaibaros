/**
 * Gmail ingestion for the Chai Bar mailbox (IMAP + app password).
 *
 *  - fetchNewMail(): pulls messages newer than the last stored UID (first run: last `MAIL_BACKFILL_DAYS`, default 90),
 *    classifies each (Uber statement, DoorDash payout, Skip, e-Transfer in/out, supplier invoice, review alert, notice),
 *    extracts the amount, the counterparty and the store, and stores the text + attachment list.
 *  - Statement-like messages become platform_statements rows (the money side of a channel).
 *
 * Credentials come only from env (GMAIL_USER / GMAIL_APP_PASSWORD); nothing is logged.
 */
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { inboxMessages, locations, platformStatements, type InboxMessage } from "@/db/schema";

type Kind = InboxMessage["kind"];

export function mailConfigured() {
  return Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
}

const money = (s: string) => Math.round(parseFloat(s.replace(/[^0-9.]/g, "")) * 100);
const first = (re: RegExp, text: string) => text.match(re)?.[1];

/** Classify by sender and subject; body only as a tie-breaker. */
/** Payroll never enters the system: QuickBooks Payroll receipts, pay statements, T4/ROE mail are skipped, not stored. */
export function isPayrollMail(from: string, subject: string) {
  const f = from.toLowerCase(), s = subject.toLowerCase();
  return /qbopayroll|payroll/.test(f) || /payroll|pay ?statement|pay ?stub|paystub|\bt4\b|record of employment|\broe\b/.test(s);
}

const COMPANY_WORDS = /\b(ltd|ltd\.|inc|inc\.|corp|corporation|limited|co\.|company|foods|solutions|mechanical|electrical|drywall|automotive|services|systems|technologies|transport|transportation|control|cleaning|linen|supply|supplies|wholesale|trading|enterprises|holdings|group|bank|hydro|fortis|city of|canada|bc)\b/i;
/** A transfer to a person rather than a business. Shown separately; the roster will refine this. */
export function looksPersonal(name: string | null | undefined) {
  if (!name) return false;
  return !COMPANY_WORDS.test(name);
}

export function classify(from: string, subject: string, body: string): Kind {
  const f = from.toLowerCase(), s = subject.toLowerCase(), b = body.slice(0, 4000).toLowerCase();
  if (/interac|payments\.interac\.ca/.test(f) || /interac e-?transfer/.test(s)) {
    if (/your \$[0-9][0-9,.]* transfer to|you sent|has accepted your transfer|your transfer to|transfer you sent/.test(s)) return "etransfer_out";
    if (/you've received|you have received|received \$|sent you|deposited into your/.test(s)) return "etransfer_in";
    if (/your \$[0-9][0-9,.]* transfer to|you sent|has accepted your transfer/.test(b)) return "etransfer_out";
    return "etransfer_in";
  }
  if (/uber/.test(f)) {
    if (/payment statement|weekly statement|payout|your weekly/.test(s) || /payment statement/.test(b)) return "uber_statement";
    if (/review|rating|feedback/.test(s)) return "review_alert";
    if (/marketing|promotion|ad campaign|report/.test(s)) return "platform_notice";
    return "platform_notice";
  }
  if (/doordash/.test(f)) {
    if (/payout|payment|deposit|direct deposit/.test(s)) return "doordash_payout";
    if (/review|rating/.test(s)) return "review_alert";
    return "platform_notice";
  }
  if (/skipthedishes|skip\.ca|skip the dishes/.test(f + " " + s)) {
    if (/statement|payout|remittance|payment/.test(s)) return "skip_statement";
    return "platform_notice";
  }
  if (/google/.test(f) && /review/.test(s + b)) return "review_alert";
  if (/subscription payment|order confirmation|your receipt from|thank you for your (order|purchase)/.test(s)) return "other";
  if (/invoice|statement of account|\bbill\b|amount due|payment due|past due|overdue/.test(s) || /invoice (no|number|#)/.test(b)) return "invoice";
  return "other";
}

/** Match a store by name words appearing in the text. */
export function guessLocation(text: string, locs: Array<{ id: string; name: string; city: string | null }>) {
  const t = text.toLowerCase();
  const scored = locs
    .map((l) => {
      const words = [l.name, l.city ?? "", ...l.name.split(/[\s(),/]+/)].filter((w) => w.length > 3).map((w) => w.toLowerCase());
      const hits = words.filter((w) => t.includes(w)).length;
      return { l, hits };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  return scored[0]?.l.id ?? null;
}

/** Amount and counterparty by kind. Tolerant: platforms change wording; we keep the raw text for re-parsing. */
export function extract(kind: Kind, subject: string, body: string) {
  const text = `${subject}\n${body}`.replace(/\u00a0/g, " ");
  const amt = (re: RegExp) => { const m = first(re, text); return m ? money(m) : null; };
  switch (kind) {
    case "etransfer_in": {
      const who = first(/received \$[0-9][0-9,]*\.?[0-9]{0,2} from (.+?)(?: and it has been| and has been|\.|,|\n|$)/i, subject) ?? first(/^(.+?) (?:has )?sent you/im, text) ?? null;
      return { amountCents: amt(/(?:received|sent you|deposit(?:ed)? of)\s*(?:CA)?\$?\s*([0-9][0-9,]*\.?[0-9]{0,2})/i) ?? amt(/\$\s*([0-9][0-9,]*\.[0-9]{2})/), counterparty: who?.trim() ?? null };
    }
    case "etransfer_out": {
      const who = first(/transfer to (.+?) has been/i, subject) ?? first(/^(?:Interac e-Transfer: )?(.+?) has accepted your transfer/i, subject) ?? first(/(?:sent to|to) (.+?)(?:\.|,| has| was|\n|$)/i, subject) ?? null;
      const name = who?.trim() ?? null;
      return { amountCents: amt(/(?:transfer of|your)\s*(?:CA)?\$\s*([0-9][0-9,]*\.?[0-9]{0,2})/i) ?? amt(/\$\s*([0-9][0-9,]*\.[0-9]{2})/), counterparty: name, personal: looksPersonal(name) };
    }
    case "doordash_payout":
      return { amountCents: amt(/(?:payout|payment|deposit)(?: of| amount| total)?:?\s*(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/i) ?? amt(/(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/), counterparty: "DoorDash", failed: /fail|unsuccessful|could not|unable to deposit|update your (?:bank|direct deposit)/i.test(text) };
    case "uber_statement":
      return {
        amountCents: amt(/(?:total payout|net payout|payout|amount paid|total earnings|you earned)[^$\n]{0,40}(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/i) ?? amt(/(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/),
        grossCents: amt(/(?:sales|gross|subtotal)[^$\n]{0,40}(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/i),
        commissionCents: amt(/(?:marketplace fee|service fee|commission|uber fee)[^$\n]{0,40}-?\s*(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/i),
        marketingCents: amt(/(?:marketing|promotion|ad spend|offers)[^$\n]{0,40}-?\s*(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/i),
        periodStart: first(/(\d{4}-\d{2}-\d{2})\s*(?:to|–|-)\s*\d{4}-\d{2}-\d{2}/, text) ?? null,
        periodEnd: first(/\d{4}-\d{2}-\d{2}\s*(?:to|–|-)\s*(\d{4}-\d{2}-\d{2})/, text) ?? null,
        counterparty: "Uber Eats",
      };
    case "skip_statement":
      return { amountCents: amt(/(?:net|payout|total|remittance)[^$\n]{0,40}(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/i) ?? amt(/\$\s*([0-9][0-9,]*\.[0-9]{2})/), counterparty: "SkipTheDishes" };
    case "invoice":
      return { amountCents: amt(/(?:amount due|total due|balance due|total|amount)[^$\n]{0,30}(?:CA)?\$\s*([0-9][0-9,]*\.[0-9]{2})/i) ?? amt(/\$\s*([0-9][0-9,]*\.[0-9]{2})/), invoiceNumber: first(/invoice\s*(?:no\.?|number|#)?\s*[:\-]?\s*([A-Z0-9\-]{3,20})/i, text) ?? null, dueDate: first(/due(?: date| on| by)?:?\s*([A-Za-z]{3,9}\.? \d{1,2},? \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})/i, text) ?? null, counterparty: null };
    default:
      return { amountCents: null, counterparty: null };
  }
}

export type IngestResult = { fetched: number; stored: number; byKind: Record<string, number>; error?: string };

export async function fetchNewMail(opts: { backfillDays?: number; max?: number } = {}): Promise<IngestResult> {
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  const out: IngestResult = { fetched: 0, stored: 0, byKind: {} };
  if (!user || !pass) return { ...out, error: "GMAIL_USER / GMAIL_APP_PASSWORD not set" };

  const [last] = await db.select({ uid: inboxMessages.uid }).from(inboxMessages).where(eq(inboxMessages.mailbox, user)).orderBy(desc(inboxMessages.uid)).limit(1);
  const locs = await db.select({ id: locations.id, name: locations.name, city: locations.city }).from(locations);

  const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user, pass }, logger: false });
  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    const since = new Date(Date.now() - (opts.backfillDays ?? Number(process.env.MAIL_BACKFILL_DAYS ?? 90)) * 86400e3);
    const range = last?.uid ? `${last.uid + 1}:*` : undefined;
    const uids = (await client.search(range ? { uid: range } : { since }, { uid: true })) as number[] | false;
    const list = (uids || []).filter((u) => !last?.uid || u > last.uid).sort((a, b) => a - b).slice(0, opts.max ?? 500);
    for (const uid of list) {
      const msg = await client.fetchOne(String(uid), { source: true, envelope: true, internalDate: true }, { uid: true });
      if (!msg || !msg.source) continue;
      out.fetched++;
      const parsed = await simpleParser(msg.source);
      const fromAddr = parsed.from?.value?.[0]?.address ?? "";
      const fromName = parsed.from?.value?.[0]?.name ?? "";
      const subject = parsed.subject ?? "";
      const text = (parsed.text ?? "").slice(0, 20000) || (parsed.html ? String(parsed.html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 20000) : "");
      if (isPayrollMail(`${fromName} <${fromAddr}>`, subject)) continue; // payroll is QuickBooks' business, never stored here
      const kind = classify(`${fromName} <${fromAddr}>`, subject, text);
      const ex = extract(kind, subject, text) as Record<string, unknown> & { amountCents: number | null; counterparty: string | null };
      const locationId = guessLocation(`${subject}\n${text.slice(0, 3000)}`, locs);
      const attachments = (parsed.attachments ?? []).map((a) => ({ filename: a.filename ?? "attachment", contentType: a.contentType, size: a.size }));
      const [row] = await db
        .insert(inboxMessages)
        .values({
          mailbox: user, uid, messageId: parsed.messageId ?? null, fromAddress: fromAddr, fromName, subject,
          receivedAt: parsed.date ?? (msg.internalDate ? new Date(msg.internalDate as string | Date) : new Date()), kind, locationId,
          amountCents: ex.amountCents ?? null, counterparty: ex.counterparty ?? (kind === "invoice" ? fromName || fromAddr : null),
          textBody: text, attachments, parsed: ex,
        })
        .onConflictDoNothing()
        .returning({ id: inboxMessages.id });
      if (!row) continue;
      out.stored++;
      out.byKind[kind] = (out.byKind[kind] ?? 0) + 1;
      await materializeStatement(row.id, kind, ex, locationId, parsed.date ?? new Date());
    }
  } finally {
    lock.release();
    await client.logout().catch(() => undefined);
  }
  return out;
}

async function materializeStatement(messageId: string, kind: Kind, ex: Record<string, unknown>, locationId: string | null, when: Date) {
  const channel = kind === "uber_statement" ? "uber_eats" : kind === "doordash_payout" ? "doordash" : kind === "skip_statement" ? "skip" : null;
  if (!channel) return;
  const day = when.toISOString().slice(0, 10);
  await db.insert(platformStatements).values({
    locationId,
    channel,
    periodStart: (ex.periodStart as string | null) ?? null,
    periodEnd: (ex.periodEnd as string | null) ?? day,
    grossCents: (ex.grossCents as number | null) ?? null,
    commissionCents: (ex.commissionCents as number | null) ?? null,
    marketingCents: (ex.marketingCents as number | null) ?? null,
    netCents: (ex.amountCents as number | null) ?? null,
    status: ex.failed ? "failed" : "reported",
    sourceMessageId: messageId,
  });
}

/** Totals for the owner's view: net received per channel per store over a window. */
export async function statementTotals(locationIds: string[], sinceDay: string) {
  if (!locationIds.length) return [];
  return db
    .select({ locationId: platformStatements.locationId, channel: platformStatements.channel, status: platformStatements.status, n: sql<number>`count(*)::int`, netCents: sql<number>`coalesce(sum(${platformStatements.netCents}),0)::int`, grossCents: sql<number>`coalesce(sum(${platformStatements.grossCents}),0)::int`, marketingCents: sql<number>`coalesce(sum(${platformStatements.marketingCents}),0)::int` })
    .from(platformStatements)
    .where(and(sql`${platformStatements.locationId} = any(${locationIds})`, sql`${platformStatements.periodEnd} >= ${sinceDay}`))
    .groupBy(platformStatements.locationId, platformStatements.channel, platformStatements.status);
}

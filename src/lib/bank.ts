import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankAccounts, bankImports, bankRules, bankTransactions, dailyCloses, factSalesDaily, locations, type BankCategory } from "@/db/schema";

const exec = promisify(execFile);

export type ParsedRow = { date: string; description: string; amountCents: number; balanceCents?: number | null };

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", sept: "09", oct: "10", nov: "11", dec: "12" };

function toCents(s: string): number | null {
  const neg = /^\(.*\)$|-/.test(s.trim());
  const n = Number(s.replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(n) || s.replace(/[^0-9]/g, "") === "") return null;
  return Math.round(n * 100) * (neg ? -1 : 1);
}

/** Normalize many date spellings to YYYY-MM-DD; `year` fills in statements that omit it. */
export function normDate(s: string, year?: number): string | null {
  s = s.trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/); // BMO export: 20261228
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/); // MM/DD/YYYY (Canadian banks export this way) — assume month first
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  m = s.match(/^([A-Za-z]{3,4})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/); // Jan 5 2026 | Jan 05
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3] ?? year ?? new Date().getFullYear()}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,4})\.?(?:\s+(\d{4}))?$/); // 05 Jan 2026
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3] ?? year ?? new Date().getFullYear()}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}`;
  return null;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === "," && !q) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/**
 * CSV from online banking. Handles:
 *  - header rows (Date, Description, Withdrawals, Deposits, Balance) — TD/Scotia/BMO/CIBC style
 *  - headerless RBC/TD exports: date, description, debit, credit, balance
 *  - single signed Amount column
 */
export function parseCsv(text: string): ParsedRow[] {
  let lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  // Bank exports often start with a preamble ("Following data is valid as of …"). Start at the header row if there is one.
  const headerAt = lines.findIndex((l) => { const c = splitCsvLine(l).map((h) => h.toLowerCase()); return c.length >= 3 && c.some((h) => /date/.test(h)) && c.some((h) => /desc|amount|debit|credit|withdraw|deposit|memo|payee/.test(h)); });
  if (headerAt > 0) lines = lines.slice(headerAt);
  const first = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const hasHeader = first.some((h) => /date|desc|amount|debit|credit|withdraw|deposit|balance/.test(h));
  const idx = (names: RegExp) => (hasHeader ? first.findIndex((h) => names.test(h)) : -1);
  const iDate = hasHeader ? idx(/date/) : 0;
  const iDesc = hasHeader ? idx(/desc|detail|memo|payee|narr/) : 1;
  const iDebit = idx(/debit|withdraw|out/);
  const iCredit = idx(/credit|deposit|in$/);
  const rows = hasHeader ? lines.slice(1) : lines;
  let iAmount = idx(/^amount|amt|cad\$|^\$|^cad$|transaction amount|^amount/);
  if (iAmount < 0) iAmount = idx(/amount/);
  const iDebit0 = idx(/debit|withdraw|out/);
  const iCredit0 = idx(/credit|deposit|in$/);
  if (hasHeader && iAmount < 0 && iDebit0 < 0 && iCredit0 < 0) {
    // Fall back to the first column that looks numeric on the first data row.
    const sample = splitCsvLine(rows[0] ?? "");
    iAmount = sample.findIndex((v, i) => i > iDate && i !== iDesc && /^-?\(?\$?[\d,]+\.\d{2}\)?$/.test(v.trim()));
  }
  const iBal = idx(/balance/);
  const out: ParsedRow[] = [];
  for (const line of rows) {
    const c = splitCsvLine(line);
    if (c.length < 3) continue;
    const date = normDate(c[iDate] ?? "");
    if (!date) continue;
    let amount: number | null = null;
    if (hasHeader) {
      if (iAmount >= 0) amount = toCents(c[iAmount]);
      else {
        const d = iDebit >= 0 ? toCents(c[iDebit]) : null;
        const cr = iCredit >= 0 ? toCents(c[iCredit]) : null;
        amount = cr && cr !== 0 ? Math.abs(cr) : d && d !== 0 ? -Math.abs(d) : 0;
      }
    } else {
      // headerless: date, desc, debit, credit, balance  OR  date, desc, amount, balance
      const nums = c.slice(2).map(toCents);
      if (c.length >= 5) { const d = nums[0]; const cr = nums[1]; amount = cr && cr !== 0 ? Math.abs(cr) : d && d !== 0 ? -Math.abs(d) : 0; }
      else amount = nums[0] ?? 0;
    }
    if (amount == null) continue;
    const balance = iBal >= 0 ? toCents(c[iBal]) : c.length >= 5 && !hasHeader ? toCents(c[4]) : null;
    // Never carry card or account numbers into the description (BMO puts the card in column 1).
    const descParts = hasHeader ? first.map((h, i) => (/desc|detail|memo|payee|narr/.test(h) && !/card|account|acct/.test(h) ? c[i] : "")).filter(Boolean) : [c[iDesc] ?? ""];
    out.push({ date, description: (descParts.join(" ") || c[iDesc] || "").replace(/'?\b\d{12,19}\b'?/g, "").replace(/\s+/g, " ").trim(), amountCents: amount, balanceCents: balance });
  }
  return out;
}

/**
 * PDF statements: pdftotext -layout, then line-by-line. Works for the common Canadian layouts
 * (TD, RBC, Scotiabank, BMO, CIBC): `Mon DD  description  [withdrawal]  [deposit]  balance`.
 * Direction is inferred from the running balance when the layout has separate columns.
 */
export async function parsePdf(buf: Buffer): Promise<{ rows: ParsedRow[]; text: string }> {
  const p = join(tmpdir(), `stmt-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  await writeFile(p, buf);
  try {
    const { stdout } = await exec("pdftotext", ["-layout", p, "-"], { maxBuffer: 50 * 1024 * 1024 });
    return { rows: parseStatementText(stdout), text: stdout };
  } finally {
    await unlink(p).catch(() => {});
  }
}

export function parseStatementText(text: string): ParsedRow[] {
  const yearMatch = text.match(/\b(20\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();
  const lines = text.split(/\r?\n/);
  const out: ParsedRow[] = [];
  let prevBalance: number | null = null;
  const openingMatch = text.match(/(?:opening|previous|beginning)\s+balance[^\d-]*(-?\$?[\d,]+\.\d{2})/i);
  if (openingMatch) prevBalance = toCents(openingMatch[1]);
  const amountRe = /-?\$?\(?[\d,]{1,12}\.\d{2}\)?(?:\s*(?:CR|DR))?/gi;
  let pending: { date: string; desc: string } | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\t/g, "  ");
    const dm = line.match(/^\s*((?:\d{4}[-/]\d{2}[-/]\d{2})|(?:[A-Za-z]{3,4}\.?\s+\d{1,2}(?:,?\s+\d{4})?)|(?:\d{1,2}\s+[A-Za-z]{3,4}\.?(?:\s+\d{4})?)|(?:\d{2}\/\d{2}(?:\/\d{4})?))\s+(.*)$/);
    if (!dm) {
      // continuation of a description (wrapped line) — append if we have a pending row without amounts
      if (pending && line.trim() && !/^\s*(page|statement|account|balance forward)/i.test(line)) pending.desc += " " + line.trim();
      continue;
    }
    let dateStr = dm[1];
    if (/^\d{2}\/\d{2}$/.test(dateStr)) dateStr = `${dateStr}/${year}`;
    const date = normDate(dateStr, year);
    if (!date) continue;
    const rest = dm[2];
    const amounts = [...rest.matchAll(amountRe)].map((m) => ({ raw: m[0], idx: m.index! }));
    if (!amounts.length) { pending = { date, desc: rest.trim() }; continue; }
    const desc = rest.slice(0, amounts[0].idx).replace(/\s+/g, " ").trim();
    const vals = amounts.map((a) => { const cr = /CR$/i.test(a.raw); const v = toCents(a.raw.replace(/\s*(CR|DR)$/i, "")); return cr && v != null ? Math.abs(v) : v; }).filter((v): v is number => v != null);
    let amount: number;
    let balance: number | null = null;
    if (vals.length >= 2) {
      balance = vals[vals.length - 1];
      const move = vals[vals.length - 2];
      if (prevBalance != null) amount = balance - prevBalance; // sign from the balance movement
      else amount = /deposit|credit|payment received|transfer in|e-transfer received|payout|settlement/i.test(desc) ? Math.abs(move) : -Math.abs(move);
      if (prevBalance != null && Math.abs(Math.abs(amount) - Math.abs(move)) > 1) amount = amount < 0 ? -Math.abs(move) : Math.abs(move); // trust the printed amount, keep inferred sign
      prevBalance = balance;
    } else {
      amount = vals[0];
      if (!/^-/.test(amounts[0].raw) && !/CR$/i.test(amounts[0].raw)) amount = /deposit|credit|received|payout|settlement|transfer in/i.test(desc) ? Math.abs(amount) : -Math.abs(amount);
    }
    if (/^(opening|closing|balance forward|total)/i.test(desc)) continue;
    out.push({ date, description: desc || (pending?.desc ?? ""), amountCents: amount, balanceCents: balance });
    pending = null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Import + dedupe
// ---------------------------------------------------------------------------

export async function importRows(accountId: string, fileName: string, format: "csv" | "pdf", fileHash: string, rows: ParsedRow[], importedBy: string | null) {
  const dup = await db.query.bankImports.findFirst({ where: (i, { and, eq }) => and(eq(i.accountId, accountId), eq(i.fileHash, fileHash)) });
  if (dup) return { importId: dup.id, rowsTotal: rows.length, rowsNew: 0, rowsDuplicate: rows.length, alreadyImported: true };
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const [imp] = await db.insert(bankImports).values({ accountId, fileName, fileHash, format, periodStart: sorted[0]?.date ?? null, periodEnd: sorted[sorted.length - 1]?.date ?? null, rowsTotal: rows.length, openingBalanceCents: sorted[0]?.balanceCents != null ? sorted[0].balanceCents - sorted[0].amountCents : null, closingBalanceCents: sorted[sorted.length - 1]?.balanceCents ?? null, importedBy }).returning();
  const [acct] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, accountId));
  const rules = await loadRules(acct.organizationId);
  const seen = new Map<string, number>();
  let rowsNew = 0;
  let rowsDuplicate = 0;
  for (const r of sorted) {
    const key = `${accountId}|${r.date}|${r.description.toLowerCase()}|${r.amountCents}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const hash = createHash("sha256").update(`${key}|${n}`).digest("hex");
    const cat = categorize(r.description, r.amountCents, rules);
    const ins = await db.insert(bankTransactions).values({ accountId, importId: imp.id, date: r.date, description: r.description, amountCents: r.amountCents, balanceCents: r.balanceCents ?? null, category: cat.category, counterparty: cat.counterparty, locationId: cat.locationId, hash }).onConflictDoNothing().returning({ id: bankTransactions.id });
    if (ins.length) rowsNew++; else rowsDuplicate++;
  }
  await db.update(bankImports).set({ rowsNew, rowsDuplicate }).where(eq(bankImports.id, imp.id));
  await reconcileAccount(accountId);
  return { importId: imp.id, rowsTotal: rows.length, rowsNew, rowsDuplicate, alreadyImported: false };
}

// ---------------------------------------------------------------------------
// Categorization
// ---------------------------------------------------------------------------

type Rule = { pattern: RegExp; category: BankCategory; counterparty: string | null; locationId: string | null; priority: number };

export const DEFAULT_RULES: Array<{ pattern: string; category: BankCategory; counterparty?: string }> = [
  // --- BMO business-banking descriptors ([DS] pre-authorized, [CW] e-Transfer, [PR] card purchase, [CK] cheque, [DM] draft) ---
  { pattern: "the chai bar fr|chai bar franch", category: "franchise_fees", counterparty: "The Chai Bar (franchisor)" },
  { pattern: "(online purchase|recurring pymnt).*uber", category: "other_expense", counterparty: "Uber (rides / orders)" },
  { pattern: "uber", category: "aggregator_payout", counterparty: "Uber Eats" },
  { pattern: "doordash", category: "aggregator_payout", counterparty: "DoorDash" },
  { pattern: "skip ?the ?dishes|skipthedishes|just eat", category: "aggregator_payout", counterparty: "SkipTheDishes" },
  { pattern: "app thru", category: "app_thru_payout", counterparty: "App Thru" },
  { pattern: "cheque returned|returned item|\\[ns\\]", category: "other_income", counterparty: "Returned cheque (NSF)" },
  { pattern: "non sufficient funds|nsf fee|\\[dc\\]fee|\\[sc\\]plan fee|clover fees", category: "bank_fees", counterparty: "Bank / processor fees" },
  { pattern: "city of (surrey|delta|white rock|vancouver)", category: "other_expense", counterparty: "City permits & licences" },
  { pattern: "realty|property mgmt|lease pmt|strata", category: "rent", counterparty: "Landlord" },
  { pattern: "\\[ds\\](dp|mrch)\\d+\\s*msp/div|king geor\\w* msp/div|moneris", category: "card_settlement", counterparty: "Moneris (card sales)" },
  { pattern: "intuit \\d+ pay/pay|\\[ds\\]payroll pay/pay|\\bpay/pay\\b", category: "payroll", counterparty: "Payroll" },
  { pattern: "etrnsfr (ad )?recvd|e-?transfer.*(recvd|received)|interac.*(recvd|received)", category: "other_income", counterparty: "e-Transfer in" },
  { pattern: "etrnsfr sent|e-?transfer sent|interac.*sent", category: "uncategorized" },
  { pattern: "\\[ck\\]no\\.|cheque|check #", category: "uncategorized" },
  { pattern: "\\[dm\\]draft|bank draft", category: "uncategorized" },
  { pattern: "b\\.?c\\.? ?hydro|fortis", category: "utilities", counterparty: "BC Hydro / Fortis" },
  { pattern: "icbc|first insurance|lns/pre", category: "insurance" },
  { pattern: "canada txd|txd/dim|receiver general|\\bcra\\b", category: "tax_cra", counterparty: "CRA" },
  { pattern: "esso|petro-?can|chevron|husky|shell |7-eleven", category: "other_expense", counterparty: "Fuel" },
  { pattern: "home depot|dollarama|canadian tire|staples|ikea|amazon\\.ca|amzn", category: "supplies" },
  { pattern: "fruiticana|bikaner|manohar|real cdn|real canadian|walmart|costco|superstore|save-on|no frills|t&t|day to day", category: "supplies" },
  // --- generic ---
  { pattern: "clover|first data|fiserv|fd merchant|merchant services|mtot dep|bankcard|global payments", category: "card_settlement", counterparty: "Clover / card processor" },
  { pattern: "stripe", category: "app_thru_payout", counterparty: "Stripe (App Thru)" },
  { pattern: "the chai bar fr|chai bar franch|royalty", category: "franchise_fees", counterparty: "The Chai Bar (franchisor)" },
  { pattern: "wagepoint|adp|ceridian|payworks|payroll|\\bpay\\b.*(deposit|dd)|rise people|humi", category: "payroll", counterparty: "Payroll" },
  { pattern: "e-?transfer|interac", category: "transfer" },
  { pattern: "receiver general|\\bcra\\b|canada revenue|\\bgst\\b|\\bpst\\b|\\bhst\\b|minister of finance|worksafe|\\bwcb\\b", category: "tax_cra", counterparty: "CRA / Minister of Finance" },
  { pattern: "rent|lease pmt|property mgmt|plaza|holdings|realty|strata", category: "rent", counterparty: "Landlord" },
  { pattern: "costco|sysco|gfs|gordon food|saputo|dairyland|agropur|wholesale|restaurant depot|fruiticana|superstore|walmart|save-on|real canadian|t&t|produce|foods? ltd|cash ?& ?carry|punjab|spice", category: "supplies" },
  { pattern: "bc hydro|fortis|telus|rogers|shaw|bell|freedom mobile|city of surrey|city of delta|utilit|water", category: "utilities" },
  { pattern: "insurance|intact|aviva|wawanesa|northbridge|co-operators", category: "insurance" },
  { pattern: "service charge|monthly (plan )?fee|\\bnsf\\b|overdraft|interest charge|bank fee|\\bfees?\\b", category: "bank_fees", counterparty: "Bank" },
  { pattern: "loan|lease|financ|cwb|leasing|equipment", category: "loan_lease" },
  { pattern: "meta|facebook|google ads|instagram|canva|print|signage", category: "marketing" },
  { pattern: "shopify|square|godaddy|vercel|railway|aws|amazon web|microsoft|google workspace|zoom|twilio|resend|openai|anthropic", category: "software" },
  { pattern: "repair|plumb|electric|hvac|refrig|maintenance", category: "repairs" },
  { pattern: "cash deposit|branch deposit|atm deposit|deposit cash", category: "cash_deposit" },
  { pattern: "transfer|\\btfr\\b", category: "transfer" },
];

async function loadRules(organizationId: string): Promise<Rule[]> {
  const rows = await db.select().from(bankRules).where(and(eq(bankRules.active, true), or(isNull(bankRules.organizationId), eq(bankRules.organizationId, organizationId)))).orderBy(asc(bankRules.priority));
  const custom = rows.map((r) => ({ pattern: new RegExp(r.pattern, "i"), category: r.category, counterparty: r.counterparty, locationId: r.locationId, priority: r.priority }));
  const defaults = DEFAULT_RULES.map((r, i) => ({ pattern: new RegExp(r.pattern, "i"), category: r.category, counterparty: r.counterparty ?? null, locationId: null, priority: 1000 + i }));
  return [...custom, ...defaults];
}

export function categorize(description: string, amountCents: number, rules: Rule[]): { category: BankCategory; counterparty: string | null; locationId: string | null } {
  for (const r of rules) {
    if (r.pattern.test(description)) {
      let cat = r.category;
      if (cat === "uncategorized") return { category: "uncategorized", counterparty: r.counterparty ?? payeeFromDescription(description), locationId: r.locationId };
      // Sign sanity: money in can't be an expense category and vice versa.
      const incomeCats: BankCategory[] = ["card_settlement", "aggregator_payout", "app_thru_payout", "cash_deposit", "other_income"];
      if (amountCents > 0 && !incomeCats.includes(cat) && cat !== "transfer") cat = cat === "tax_cra" ? "other_income" : cat === "payroll" || cat === "supplies" || cat === "rent" ? "other_income" : cat;
      let cp = r.counterparty;
      if (amountCents < 0 && incomeCats.includes(cat)) { if (cat === "card_settlement") { cat = "bank_fees"; cp = "Card processor fees"; } else if (cat === "aggregator_payout") { cat = "bank_fees"; cp = `${cp ?? "Platform"} fees / adjustments`; } else cat = "other_expense"; }
      return { category: cat, counterparty: cp, locationId: r.locationId };
    }
  }
  return { category: amountCents > 0 ? "other_income" : "uncategorized", counterparty: amountCents > 0 ? null : payeeFromDescription(description), locationId: null };
}

/** Who the money went to, from the bank's one-line description. */
export function payeeFromDescription(d: string): string | null {
  const s = d.replace(/\s+/g, " ").trim();
  let m = s.match(/etrnsfr sent\s+(.+?)(?:\s+[0-9]{6,}[A-Z0-9]{3,})?$/i) ?? s.match(/e-?transfer sent\s+(?:to\s+)?(.+?)(?:\s+[0-9]{6,}[A-Z0-9]{3,})?$/i);
  if (m) return titleCase(m[1]);
  m = s.match(/\[ck\]no\.?\s*(\d+)/i) ?? s.match(/cheque\s*#?\s*(\d+)/i);
  if (m) return `Cheque #${m[1]}`;
  if (/\[dm\]draft|bank draft/i.test(s)) return "Bank draft";
  m = s.match(/^\[OP\](?:online purchase|recurring pymnt)\s+\d{1,2}[A-Z]{3}\d{4}\s*(.+?)(?:\s+[A-Z0-9]{6,}\s+[A-Z]{2})?$/i);
  if (m) return titleCase(m[1].replace(/\s+[A-Z]{2}$/, ""));
  m = s.match(/^\[(?:PR|DS|CW|RN)\](.+?)(?:\s+#\s*\d+|\s+\d{3,}.*|\s+(?:MSP\/DIV|PAY\/PAY|LNS\/PRE|CHB\/ELE|INS\/ASS|TXD\/DIM).*)?$/i);
  if (m) return titleCase(m[1]);
  return null;
}
function titleCase(s: string) { return s.trim().toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\bLtd\b/g, "Ltd").replace(/\bInc\b/g, "Inc"); }

export async function recategorizeAccount(accountId: string, onlyUnreviewed = true) {
  const [acct] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, accountId));
  const rules = await loadRules(acct.organizationId);
  const rows = await db.select().from(bankTransactions).where(and(eq(bankTransactions.accountId, accountId), onlyUnreviewed ? eq(bankTransactions.reviewed, false) : sql`true`));
  for (const t of rows) {
    const c = categorize(t.description, t.amountCents, rules);
    if (c.category !== t.category || c.counterparty !== t.counterparty) await db.update(bankTransactions).set({ category: c.category, counterparty: c.counterparty, locationId: c.locationId ?? t.locationId }).where(eq(bankTransactions.id, t.id));
  }
}

// ---------------------------------------------------------------------------
// Reconciliation: card settlements ↔ daily closes (card tender), ±3 days, 2% tolerance
// ---------------------------------------------------------------------------

export async function reconcileAccount(accountId: string) {
  const [acct] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, accountId));
  const locs = await db.select().from(locations).where(eq(locations.organizationId, acct.organizationId));
  if (!locs.length) return { matched: 0 };
  const settlements = await db.select().from(bankTransactions).where(and(eq(bankTransactions.accountId, accountId), eq(bankTransactions.category, "card_settlement"), isNull(bankTransactions.matchRef)));
  if (!settlements.length) return { matched: 0 };
  const minDate = settlements.reduce((a, s) => (s.date < a ? s.date : a), "9999");
  const maxDate = settlements.reduce((a, s) => (s.date > a ? s.date : a), "0000");
  const from = shiftDay(minDate, -4);
  const to = shiftDay(maxDate, 1);
  // Card totals per day: from locked closes if present, else from facts (gross+tax+tips of non-cash — approximate).
  const closes = await db.select().from(dailyCloses).where(and(inArray(dailyCloses.locationId, locs.map((l) => l.id)), gte(dailyCloses.day, from), lte(dailyCloses.day, to)));
  const facts = await db.select().from(factSalesDaily).where(and(inArray(factSalesDaily.locationId, locs.map((l) => l.id)), gte(factSalesDaily.day, from), lte(factSalesDaily.day, to)));
  const candidates: Array<{ locationId: string; day: string; cents: number }> = [];
  for (const c of closes) { const card = Object.entries(c.byTender).filter(([k]) => k !== "cash" && k !== "aggregator").reduce((a, [, v]) => a + v, 0); if (card > 0) candidates.push({ locationId: c.locationId, day: c.day, cents: card }); }
  for (const f of facts) { if (closes.some((c) => c.locationId === f.locationId && c.day === f.day)) continue; const approx = Math.round((f.grossCents + f.gstCents + f.pstCents + f.tipsCents) * 0.7); if (approx > 0) candidates.push({ locationId: f.locationId, day: f.day, cents: approx }); }
  const used = new Set<string>();
  let matched = 0;
  for (const s of settlements) {
    let best: { c: (typeof candidates)[number]; delta: number } | null = null;
    for (const c of candidates) {
      const key = `${c.locationId}:${c.day}`;
      if (used.has(key)) continue;
      const dd = daysBetween(c.day, s.date);
      if (dd < 0 || dd > 3) continue; // settlement lands 0–3 days after the sales day
      const delta = s.amountCents - c.cents;
      if (Math.abs(delta) <= Math.max(200, c.cents * 0.02) && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { c, delta };
    }
    if (best) {
      used.add(`${best.c.locationId}:${best.c.day}`);
      await db.update(bankTransactions).set({ matchRef: `daily_close:${best.c.locationId}:${best.c.day}`, matchDeltaCents: best.delta, locationId: best.c.locationId }).where(eq(bankTransactions.id, s.id));
      matched++;
    }
  }
  return { matched };
}

function shiftDay(day: string, n: number) { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(a: string, b: string) { return Math.round((new Date(b + "T12:00:00Z").getTime() - new Date(a + "T12:00:00Z").getTime()) / 86400000); }

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------

export async function monthlySummary(organizationId: string, months = 6) {
  const accts = await db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.organizationId, organizationId));
  if (!accts.length) return [];
  const since = new Date(); since.setMonth(since.getMonth() - months + 1); since.setDate(1);
  const rows = await db
    .select({ month: sql<string>`left(${bankTransactions.date}, 7)`, category: bankTransactions.category, cents: sql<number>`sum(${bankTransactions.amountCents})`, n: sql<number>`count(*)` })
    .from(bankTransactions)
    .where(and(inArray(bankTransactions.accountId, accts.map((a) => a.id)), gte(bankTransactions.date, since.toISOString().slice(0, 10))))
    .groupBy(sql`left(${bankTransactions.date}, 7)`, bankTransactions.category)
    .orderBy(desc(sql`left(${bankTransactions.date}, 7)`));
  return rows.map((r) => ({ ...r, cents: Number(r.cents), n: Number(r.n) }));
}

export const INCOME_CATEGORIES: BankCategory[] = ["card_settlement", "aggregator_payout", "app_thru_payout", "cash_deposit", "other_income"];
export const CATEGORY_LABEL: Record<BankCategory, string> = {
  card_settlement: "Card settlements (Clover)", aggregator_payout: "Delivery app payouts", app_thru_payout: "App Thru payouts (Stripe)", cash_deposit: "Cash deposits", other_income: "Other income", transfer: "Transfers", payroll: "Payroll", rent: "Rent", supplies: "Food & supplies", utilities: "Utilities", franchise_fees: "Franchise fees", insurance: "Insurance", tax_cra: "Tax & remittances", bank_fees: "Bank fees", loan_lease: "Loans & leases", marketing: "Marketing", software: "Software", repairs: "Repairs & maintenance", owner_draw: "Owner draws", other_expense: "Other expense", uncategorized: "Uncategorized",
};

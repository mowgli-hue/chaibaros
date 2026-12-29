"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLog, bankAccounts, bankRules, bankTransactions } from "@/db/schema";
import { assertOrgOwner, requireViewer } from "@/lib/access";
import { importRows, parseCsv, parsePdf, recategorizeAccount, reconcileAccount } from "@/lib/bank";

export async function createBankAccount(formData: FormData) {
  const viewer = await requireViewer();
  const organizationId = String(formData.get("organizationId"));
  assertOrgOwner(viewer, organizationId);
  const d = z.object({ bankName: z.string().min(1), nickname: z.string().min(1), last4: z.string().max(4).optional() }).parse(Object.fromEntries(formData));
  await db.insert(bankAccounts).values({ organizationId, bankName: d.bankName, nickname: d.nickname, last4: d.last4 || null });
  revalidatePath("/bank");
}

/** Upload one or more statement files (PDF or CSV). */
export async function uploadStatements(formData: FormData) {
  const viewer = await requireViewer();
  const accountId = String(formData.get("accountId"));
  const acct = await db.query.bankAccounts.findFirst({ where: (a, { eq }) => eq(a.id, accountId) });
  if (!acct) throw new Error("Account not found");
  assertOrgOwner(viewer, acct.organizationId);
  const files = formData.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) throw new Error("No files");
  const results: string[] = [];
  for (const f of files) {
    const buf = Buffer.from(await f.arrayBuffer());
    const hash = createHash("sha256").update(buf).digest("hex");
    const isPdf = f.name.toLowerCase().endsWith(".pdf") || buf.subarray(0, 4).toString() === "%PDF";
    const rows = isPdf ? (await parsePdf(buf)).rows : parseCsv(buf.toString("utf8"));
    if (!rows.length) { results.push(`${f.name}: no transactions recognised`); continue; }
    const r = await importRows(accountId, f.name, isPdf ? "pdf" : "csv", hash, rows, viewer.id);
    results.push(`${f.name}: ${r.alreadyImported ? "already imported" : `${r.rowsNew} new, ${r.rowsDuplicate} duplicates`}`);
    await db.insert(auditLog).values({ actorId: viewer.id, entity: "bank_import", entityId: r.importId, action: "import", diff: { file: f.name, rows: r.rowsTotal, new: r.rowsNew } });
  }
  const { syncBankQueries } = await import("@/lib/bank-review");
  const q = await syncBankQueries([acct.organizationId]);
  results.push(`${q.questions} payments need your answer — see Actions`);
  revalidatePath("/bank"); revalidatePath("/actions");
  // Surface result via query string
  redirect(`/bank?account=${accountId}&msg=${encodeURIComponent(results.join(" · "))}`);
}

export async function updateTransaction(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("id"));
  const t = await db.query.bankTransactions.findFirst({ where: (x, { eq }) => eq(x.id, id), with: { account: true } });
  if (!t) return;
  assertOrgOwner(viewer, t.account.organizationId);
  const category = String(formData.get("category")) as typeof t.category;
  const counterparty = String(formData.get("counterparty") ?? "") || null;
  const locationId = String(formData.get("locationId") ?? "") || null;
  const note = String(formData.get("note") ?? "") || null;
  const makeRule = formData.get("makeRule") === "on";
  await db.update(bankTransactions).set({ category, counterparty, locationId, note, reviewed: true }).where(eq(bankTransactions.id, id));
  if (makeRule) {
    // Rule from the first 2–3 distinctive words of the description.
    const words = t.description.replace(/[0-9#*]+/g, " ").trim().split(/\s+/).filter((w) => w.length > 2).slice(0, 3);
    if (words.length) {
      await db.insert(bankRules).values({ organizationId: t.account.organizationId, pattern: words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), category, counterparty, locationId, priority: 10 });
      await recategorizeAccount(t.accountId);
    }
  }
  revalidatePath("/bank");
}

export async function addRule(formData: FormData) {
  const viewer = await requireViewer();
  const organizationId = String(formData.get("organizationId"));
  assertOrgOwner(viewer, organizationId);
  const d = z.object({ pattern: z.string().min(2), category: z.string(), counterparty: z.string().optional(), locationId: z.string().optional() }).parse(Object.fromEntries(formData));
  try { new RegExp(d.pattern, "i"); } catch { throw new Error("Invalid pattern"); }
  await db.insert(bankRules).values({ organizationId, pattern: d.pattern, category: d.category as typeof bankTransactions.$inferSelect.category, counterparty: d.counterparty || null, locationId: d.locationId || null, priority: 10 });
  const accts = await db.select().from(bankAccounts).where(eq(bankAccounts.organizationId, organizationId));
  for (const a of accts) await recategorizeAccount(a.id);
  revalidatePath("/bank");
}

export async function deleteRule(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("id"));
  const r = await db.query.bankRules.findFirst({ where: (x, { eq }) => eq(x.id, id) });
  if (!r?.organizationId) return;
  assertOrgOwner(viewer, r.organizationId);
  await db.delete(bankRules).where(eq(bankRules.id, id));
  revalidatePath("/bank");
}

export async function rerunReconcile(formData: FormData) {
  const viewer = await requireViewer();
  const accountId = String(formData.get("accountId"));
  const acct = await db.query.bankAccounts.findFirst({ where: (a, { eq }) => eq(a.id, accountId) });
  if (!acct) return;
  assertOrgOwner(viewer, acct.organizationId);
  await recategorizeAccount(accountId);
  await reconcileAccount(accountId);
  revalidatePath("/bank");
  void and;
}

/** Owner answers a "what was this payment for?" card on the Actions board. */
export async function answerBankQuery(formData: FormData) {
  const viewer = await requireViewer();
  const { explainPayee, syncBankQueries } = await import("@/lib/bank-review");
  const { actionItems } = await import("@/db/schema");
  const id = String(formData.get("id"));
  const a = await db.query.actionItems.findFirst({ where: (x, { eq }) => eq(x.id, id) });
  if (!a) return;
  const organizationId = a.dedupeKey.split(":")[1];
  assertOrgOwner(viewer, organizationId);
  const category = String(formData.get("category")) as Parameters<typeof explainPayee>[0]["category"];
  const note = String(formData.get("note") ?? "").trim() || null;
  const locationId = String(formData.get("locationId") ?? "") || null;
  const counterparty = String(formData.get("counterparty") ?? "").trim() || a.counterparty;
  const txIds = a.sourceMessageIds.filter((s) => s.startsWith("tx:")).map((s) => s.slice(3));
  await explainPayee({ organizationId, payee: a.counterparty ?? "", counterparty, txIds, category, note, locationId, makeRule: formData.get("makeRule") !== "off" });
  await db.update(actionItems).set({ status: "done", resolvedAt: new Date(), resolvedBy: viewer.id }).where(eq(actionItems.id, id));
  await db.insert(auditLog).values({ actorId: viewer.id, entity: "bank_query", entityId: id, action: "answer", diff: { payee: a.counterparty, category, note, locationId } });
  await syncBankQueries(viewer.organizationIds);
  revalidatePath("/actions"); revalidatePath("/bank");
}

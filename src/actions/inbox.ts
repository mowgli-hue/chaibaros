"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/access";
import { fetchNewMail, mailConfigured, isPayrollMail, classify, extract } from "@/lib/mail-ingest";
import { db } from "@/db";
import { inboxMessages } from "@/db/schema";
import { eq, sql } from "drizzle-orm";

/** Owner-only: pull new mail now instead of waiting for the 15-minute cycle. */
export async function fetchMailNow() {
  const viewer = await requireViewer();
  if (!viewer.isOwner && !viewer.isFranchisor) throw new Error("Owner only");
  if (!mailConfigured()) redirect("/inbox?msg=" + encodeURIComponent("Set GMAIL_USER and GMAIL_APP_PASSWORD in Railway first."));
  let msg: string;
  try {
    const r = await fetchNewMail({ max: 300 });
    msg = `Fetched ${r.fetched}, stored ${r.stored}` + (Object.keys(r.byKind).length ? ` (${Object.entries(r.byKind).map(([k, n]) => `${k} ${n}`).join(", ")})` : "");
  } catch (e) {
    msg = "Mail error: " + (e instanceof Error ? e.message : String(e));
  }
  revalidatePath("/inbox");
  redirect("/inbox?msg=" + encodeURIComponent(msg));
}

/** Owner-only: drop stored payroll mail and re-run classification on everything else (after a parser improvement). */
export async function reclassifyInbox() {
  const viewer = await requireViewer();
  if (!viewer.isOwner && !viewer.isFranchisor) throw new Error("Owner only");
  const rows = await db.select({ id: inboxMessages.id, fromAddress: inboxMessages.fromAddress, fromName: inboxMessages.fromName, subject: inboxMessages.subject, textBody: inboxMessages.textBody }).from(inboxMessages);
  let removed = 0, changed = 0;
  for (const r of rows) {
    const from = `${r.fromName ?? ""} <${r.fromAddress ?? ""}>`;
    if (isPayrollMail(from, r.subject ?? "")) { await db.delete(inboxMessages).where(eq(inboxMessages.id, r.id)); removed++; continue; }
    const kind = classify(from, r.subject ?? "", r.textBody ?? "");
    const ex = extract(kind, r.subject ?? "", r.textBody ?? "") as Record<string, unknown> & { amountCents: number | null; counterparty: string | null };
    await db.update(inboxMessages).set({ kind, amountCents: ex.amountCents ?? null, counterparty: ex.counterparty ?? (kind === "invoice" ? r.fromName || r.fromAddress : null), parsed: ex }).where(eq(inboxMessages.id, r.id));
    changed++;
  }
  revalidatePath("/inbox");
  redirect("/inbox?msg=" + encodeURIComponent(`Reclassified ${changed} messages; removed ${removed} payroll messages.`));
}

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/access";
import { fetchNewMail, mailConfigured } from "@/lib/mail-ingest";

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

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages } from "@/db/schema";
import { requireViewer } from "@/lib/access";
import { ackMessage, canSee, markRead, openDirect, postMessage } from "@/lib/chat";

export async function sendMessage(formData: FormData) {
  const viewer = await requireViewer();
  const channelId = String(formData.get("channelId"));
  const body = String(formData.get("body") ?? "");
  const link = String(formData.get("link") ?? "").trim();
  const attachments = link ? [{ url: link, name: link.replace(/^https?:\/\//, "").slice(0, 40), type: /\.(png|jpe?g|gif|webp)$/i.test(link) ? "image" : "link" }] : [];
  await postMessage(viewer, channelId, body, { requiresAck: formData.get("requiresAck") === "on", pinned: formData.get("pinned") === "on", attachments });
  revalidatePath(`/app/chat/${channelId}`);
  revalidatePath("/app/chat");
}

export async function acknowledge(formData: FormData) {
  const viewer = await requireViewer();
  const messageId = String(formData.get("messageId"));
  const m = await db.query.chatMessages.findFirst({ where: (t, { eq }) => eq(t.id, messageId) });
  if (!m || !(await canSee(viewer, m.channelId))) throw new Error("Not allowed");
  await ackMessage(viewer.id, messageId);
  revalidatePath(`/app/chat/${m.channelId}`);
}

export async function readChannel(channelId: string) {
  const viewer = await requireViewer();
  if (await canSee(viewer, channelId)) await markRead(viewer.id, channelId);
}

export async function deleteMessage(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("messageId"));
  const m = await db.query.chatMessages.findFirst({ where: (t, { eq }) => eq(t.id, id) });
  if (!m) return;
  const ch = await canSee(viewer, m.channelId);
  const isMgr = viewer.isOwner || viewer.isFranchisor || viewer.locations.some((l) => ["manager"].includes(l.role));
  if (!ch || (m.authorId !== viewer.id && !isMgr)) throw new Error("Not allowed");
  await db.update(chatMessages).set({ deletedAt: new Date() }).where(eq(chatMessages.id, id));
  revalidatePath(`/app/chat/${m.channelId}`);
}

export async function togglePin(formData: FormData) {
  const viewer = await requireViewer();
  const id = String(formData.get("messageId"));
  const m = await db.query.chatMessages.findFirst({ where: (t, { eq }) => eq(t.id, id) });
  if (!m) return;
  const isMgr = viewer.isOwner || viewer.isFranchisor || viewer.locations.some((l) => l.role === "manager");
  if (!isMgr) throw new Error("Managers only");
  await db.update(chatMessages).set({ pinned: !m.pinned }).where(eq(chatMessages.id, id));
  revalidatePath(`/app/chat/${m.channelId}`);
}

export async function startDirect(formData: FormData) {
  const viewer = await requireViewer();
  const otherUserId = String(formData.get("userId"));
  const c = await openDirect(viewer, otherUserId);
  revalidatePath("/app/chat");
  redirect(`/app/chat/${c.id}`);
}

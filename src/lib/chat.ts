import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { chatAcks, chatChannels, chatMembers, chatMessages, memberships, users, type ChatChannel } from "@/db/schema";
import { RoleRank, type Viewer } from "./access";
import { sendPushToUsers } from "./push";

/** Channels this person can see: announcements for their brand/org, the store channel of every store they belong to, managers channel if manager+, and their DMs. */
export async function channelsFor(viewer: Viewer) {
  const locIds = viewer.locations.map((l) => l.id);
  const orgIds = [...new Set(viewer.locations.map((l) => l.organizationId))];
  const brandIds = [...new Set(viewer.locations.map((l) => l.brandId))];
  const isMgr = viewer.isOwner || viewer.isFranchisor || viewer.locations.some((l) => RoleRank[l.role] >= RoleRank.manager);
  const dmIds = (await db.select({ id: chatMembers.channelId }).from(chatMembers).where(eq(chatMembers.userId, viewer.id))).map((r) => r.id);
  const rows = await db
    .select()
    .from(chatChannels)
    .where(
      and(
        eq(chatChannels.archived, false),
        or(
          and(eq(chatChannels.kind, "announcements"), or(and(isNull(chatChannels.organizationId), brandIds.length ? inArray(chatChannels.brandId, brandIds) : sql`false`), orgIds.length ? inArray(chatChannels.organizationId, orgIds) : sql`false`)),
          and(eq(chatChannels.kind, "store"), locIds.length ? inArray(chatChannels.locationId, locIds) : sql`false`),
          isMgr ? and(eq(chatChannels.kind, "managers"), orgIds.length ? inArray(chatChannels.organizationId, orgIds) : sql`false`) : sql`false`,
          dmIds.length ? inArray(chatChannels.id, dmIds) : sql`false`,
        ),
      ),
    )
    .orderBy(desc(chatChannels.lastMessageAt));
  // unread counts
  const reads = await db.select().from(chatMembers).where(and(eq(chatMembers.userId, viewer.id), inArray(chatMembers.channelId, rows.map((r) => r.id).concat("-"))));
  const readMap = new Map(reads.map((r) => [r.channelId, r.lastReadAt]));
  const unread = await Promise.all(
    rows.map(async (c) => {
      const since = readMap.get(c.id);
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)` })
        .from(chatMessages)
        .where(and(eq(chatMessages.channelId, c.id), isNull(chatMessages.deletedAt), since ? gt(chatMessages.createdAt, since) : sql`true`, sql`${chatMessages.authorId} is distinct from ${viewer.id}`));
      return Number(n);
    }),
  );
  return rows.map((c, i) => ({ ...c, unread: unread[i] }));
}

export function canPost(viewer: Viewer, channel: ChatChannel) {
  const best = Math.max(viewer.isFranchisor ? RoleRank.franchisor : 0, viewer.isOwner ? RoleRank.owner : 0, ...viewer.locations.map((l) => RoleRank[l.role]), 0);
  return best >= RoleRank[channel.postMinRole];
}

export async function canSee(viewer: Viewer, channelId: string) {
  const list = await channelsFor(viewer);
  return list.find((c) => c.id === channelId) ?? null;
}

export async function postMessage(viewer: Viewer, channelId: string, body: string, opts: { requiresAck?: boolean; pinned?: boolean; attachments?: Array<{ url: string; name: string; type: string }> } = {}) {
  const channel = await canSee(viewer, channelId);
  if (!channel) throw new Error("Not a member of this channel");
  if (!canPost(viewer, channel)) throw new Error("Only managers can post here");
  const text = body.trim();
  if (!text && !(opts.attachments?.length)) throw new Error("Empty message");
  const [msg] = await db.insert(chatMessages).values({ channelId, authorId: viewer.id, body: text, requiresAck: Boolean(opts.requiresAck), pinned: Boolean(opts.pinned), attachments: opts.attachments ?? [] }).returning();
  await db.update(chatChannels).set({ lastMessageAt: msg.createdAt }).where(eq(chatChannels.id, channelId));
  await markRead(viewer.id, channelId);
  // Push to everyone else who can see the channel.
  const recipients = (await audienceFor(channel)).filter((id) => id !== viewer.id);
  void sendPushToUsers(recipients, { title: channel.kind === "announcements" ? `📣 ${channel.name}` : channel.name, body: `${viewer.name ?? "Someone"}: ${text.slice(0, 120)}`, url: `/app/chat/${channelId}` });
  return msg;
}

/** Everyone who can see a group channel (store members, org managers, brand/org for announcements). */
export async function audienceFor(channel: ChatChannel): Promise<string[]> {
  if (channel.kind === "direct") return (await db.select({ id: chatMembers.userId }).from(chatMembers).where(eq(chatMembers.channelId, channel.id))).map((r) => r.id);
  if (channel.kind === "store" && channel.locationId) {
    const rows = await db.select({ id: memberships.userId }).from(memberships).where(eq(memberships.locationId, channel.locationId));
    const owners = channel.organizationId ? await db.select({ id: memberships.userId }).from(memberships).where(eq(memberships.organizationId, channel.organizationId)) : [];
    return [...new Set([...rows, ...owners].map((r) => r.id))];
  }
  if (channel.kind === "managers" && channel.organizationId) {
    const locs = await db.query.locations.findMany({ where: (l, { eq }) => eq(l.organizationId, channel.organizationId!) });
    const rows = await db.select({ id: memberships.userId, role: memberships.role }).from(memberships).where(or(inArray(memberships.locationId, locs.map((l) => l.id).concat("-")), eq(memberships.organizationId, channel.organizationId)));
    return [...new Set(rows.filter((r) => RoleRank[r.role] >= RoleRank.manager).map((r) => r.id))];
  }
  if (channel.kind === "announcements") {
    const locs = channel.organizationId
      ? await db.query.locations.findMany({ where: (l, { eq }) => eq(l.organizationId, channel.organizationId!) })
      : channel.brandId
        ? await db.query.locations.findMany({ where: (l, { eq }) => eq(l.brandId, channel.brandId!) })
        : [];
    const rows = await db.select({ id: memberships.userId }).from(memberships).where(or(inArray(memberships.locationId, locs.map((l) => l.id).concat("-")), channel.organizationId ? eq(memberships.organizationId, channel.organizationId) : channel.brandId ? eq(memberships.brandId, channel.brandId) : sql`false`));
    return [...new Set(rows.map((r) => r.id))];
  }
  return [];
}

export async function markRead(userId: string, channelId: string) {
  await db.insert(chatMembers).values({ channelId, userId, lastReadAt: new Date() }).onConflictDoUpdate({ target: [chatMembers.channelId, chatMembers.userId], set: { lastReadAt: new Date() } });
}

export async function messagesFor(channelId: string, limit = 60, before?: Date) {
  const rows = await db
    .select({ m: chatMessages, author: users.name, authorId: users.id })
    .from(chatMessages)
    .leftJoin(users, eq(users.id, chatMessages.authorId))
    .where(and(eq(chatMessages.channelId, channelId), isNull(chatMessages.deletedAt), before ? sql`${chatMessages.createdAt} < ${before}` : sql`true`))
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit);
  const ids = rows.map((r) => r.m.id);
  const acks = ids.length ? await db.select().from(chatAcks).where(inArray(chatAcks.messageId, ids)) : [];
  return rows.reverse().map((r) => ({ ...r.m, author: r.author ?? "Removed user", ackedBy: acks.filter((a) => a.messageId === r.m.id).map((a) => a.userId) }));
}

export async function ackMessage(userId: string, messageId: string) {
  await db.insert(chatAcks).values({ messageId, userId }).onConflictDoNothing();
}

/** Ensure the standard channels exist for an organization and its stores. Safe to call repeatedly. */
export async function ensureStandardChannels(brandId: string, organizationId: string, locationList: Array<{ id: string; name: string }>, createdBy: string | null) {
  const existing = await db.select().from(chatChannels).where(or(eq(chatChannels.organizationId, organizationId), eq(chatChannels.brandId, brandId)));
  const has = (pred: (c: ChatChannel) => boolean) => existing.some(pred);
  if (!has((c) => c.kind === "announcements" && c.organizationId === organizationId)) await db.insert(chatChannels).values({ kind: "announcements", name: "Announcements", brandId, organizationId, postMinRole: "manager", createdBy });
  if (!has((c) => c.kind === "managers" && c.organizationId === organizationId)) await db.insert(chatChannels).values({ kind: "managers", name: "Managers", brandId, organizationId, postMinRole: "manager", createdBy });
  for (const l of locationList) {
    if (!has((c) => c.kind === "store" && c.locationId === l.id)) await db.insert(chatChannels).values({ kind: "store", name: `${l.name} team`, brandId, organizationId, locationId: l.id, postMinRole: "staff", createdBy });
  }
}

export async function openDirect(viewer: Viewer, otherUserId: string) {
  // Only with people who share a store.
  const shared = await db.select({ id: memberships.userId }).from(memberships).where(and(eq(memberships.userId, otherUserId), inArray(memberships.locationId, viewer.locations.map((l) => l.id).concat("-"))));
  if (!shared.length && !viewer.isOwner && !viewer.isFranchisor) throw new Error("You can only message people at your store");
  const mine = (await db.select({ id: chatMembers.channelId }).from(chatMembers).where(eq(chatMembers.userId, viewer.id))).map((r) => r.id);
  if (mine.length) {
    const theirs = await db.select({ id: chatMembers.channelId }).from(chatMembers).where(and(eq(chatMembers.userId, otherUserId), inArray(chatMembers.channelId, mine)));
    for (const t of theirs) {
      const [c] = await db.select().from(chatChannels).where(and(eq(chatChannels.id, t.id), eq(chatChannels.kind, "direct")));
      if (c) return c;
    }
  }
  const [other] = await db.select({ name: users.name }).from(users).where(eq(users.id, otherUserId));
  const [c] = await db.insert(chatChannels).values({ kind: "direct", name: `${viewer.name ?? "Me"} & ${other?.name ?? "Teammate"}`, brandId: viewer.locations[0]?.brandId ?? null, createdBy: viewer.id }).returning();
  await db.insert(chatMembers).values([{ channelId: c.id, userId: viewer.id }, { channelId: c.id, userId: otherUserId }]);
  return c;
}

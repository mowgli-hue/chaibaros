import { json } from "@/lib/api-auth";
import { authenticateStaff } from "@/lib/staff-auth";
import { channelsFor } from "@/lib/chat";
export const dynamic = "force-dynamic";

/** GET /api/v1/staff/chat → channels with unread counts. */
export async function GET(req: Request) {
  const a = await authenticateStaff(req, "");
  if (a instanceof Response) return a;
  const list = await channelsFor(a.viewer);
  return json({ channels: list.map((c) => ({ id: c.id, kind: c.kind, name: c.name, location_id: c.locationId, can_post: c.postMinRole === "staff" || a.viewer.locations.some((l) => ["manager", "owner", "franchisor"].includes(l.role)) || a.viewer.isOwner, unread: c.unread, last_message_at: c.lastMessageAt })) });
}

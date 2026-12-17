import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { staff } from '@/db/schema';
import { actorLabel, displayName, looksLikeEmail } from '@/lib/people';

/**
 * Who did it, for records that store a name and a user id. New records already store a proper name. Older ones may have an
 * email address saved as the name, so the person is found again from their user id: a staff member is shown by their name
 * or role, and anyone with no staff row is the owner (the owner's account is the only one that has none).
 */
export async function actorResolver(tenantId: string, userIds: (string | null | undefined)[]) {
  const ids = [...new Set(userIds.filter((u): u is string => Boolean(u)))];
  const rows = ids.length
    ? await db.select({ clerkId: staff.clerkId, name: staff.name, role: staff.role }).from(staff)
        .where(and(eq(staff.tenantId, tenantId), inArray(staff.clerkId, ids)))
    : [];
  const byId = new Map(rows.map((r) => [r.clerkId, displayName(r.name, r.role)]));

  return (storedName: string | null | undefined, userId: string | null | undefined): string | null => {
    if (storedName && storedName.trim() && !looksLikeEmail(storedName)) return storedName;
    if (userId) return byId.get(userId) ?? 'Owner';
    return actorLabel(storedName);
  };
}

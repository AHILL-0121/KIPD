import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { tenants } from '@/db/schema';
import { HttpError } from '@/lib/http';

/** Does this business run a Kitchen Display? Defaults to yes. */
export async function getKdsEnabled(tenantId: string): Promise<boolean> {
  const [row] = await db.select({ kdsEnabled: tenants.kdsEnabled }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return row?.kdsEnabled ?? true;
}

/** Kitchen Display routes call this first, so a switched-off display cannot be used by a stale tab or a hand-typed address. */
export async function requireKdsEnabled(tenantId: string): Promise<void> {
  if (!(await getKdsEnabled(tenantId))) throw new HttpError(409, 'The Kitchen Display is switched off for this business. Turn it on in Settings > Kitchen.');
}

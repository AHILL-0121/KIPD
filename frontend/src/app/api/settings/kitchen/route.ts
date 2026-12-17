import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { tenants } from '@/db/schema';
import { ROLES, requireTenant } from '@/lib/auth';
import { handleError, parseJson } from '@/lib/http';
import { getKdsEnabled } from '@/lib/kitchen-settings';
import { writeTenantAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/** Anyone who works the floor may read whether the Kitchen Display is on. */
export async function GET() {
  try {
    const { tenantId } = await requireTenant([...new Set([...ROLES.kitchen, ...ROLES.billing])]);
    return NextResponse.json({ kdsEnabled: await getKdsEnabled(tenantId) });
  } catch (error) {
    return handleError(error, 'Failed to load kitchen settings');
  }
}

/** Owners and managers switch the Kitchen Display on or off. */
export async function PUT(request: NextRequest) {
  try {
    const { tenantId, userId, userName } = await requireTenant(ROLES.manage);
    const { kdsEnabled } = await parseJson(request, z.object({ kdsEnabled: z.boolean() }));
    await db.update(tenants).set({ kdsEnabled, updatedAt: new Date() }).where(eq(tenants.id, tenantId));
    void writeTenantAudit({
      tenantId, actorUserId: userId, actorName: userName,
      action: 'settings.kitchen', targetType: 'tenant', targetId: tenantId, metadata: { kdsEnabled },
    });
    return NextResponse.json({ kdsEnabled });
  } catch (error) {
    return handleError(error, 'Failed to save kitchen settings');
  }
}

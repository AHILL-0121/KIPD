import { NextRequest, NextResponse } from 'next/server';
import { ROLES, requireTenant } from '@/lib/auth';
import { handleError } from '@/lib/http';
import { ownedLedgerAccount } from '@/lib/tenant-scope';
import { resetShareToken } from '@/lib/ledger-share';
import { writeTenantAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/** Makes a new public statement link for a customer. The one already shared stops working. Owners and managers only. */
export async function POST(_request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { tenantId, userId, userName } = await requireTenant(ROLES.manage);
    const account = await ownedLedgerAccount(tenantId, params.id);
    const token = await resetShareToken(tenantId, account.id);
    void writeTenantAudit({ tenantId, actorUserId: userId, actorName: userName, action: 'ledger.share_reset', targetType: 'ledger_account', targetId: account.id });
    return NextResponse.json({ success: true, shareToken: token });
  } catch (error) {
    return handleError(error, 'Failed to reset the statement link');
  }
}

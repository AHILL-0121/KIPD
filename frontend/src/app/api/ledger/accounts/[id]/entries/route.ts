import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { ROLES, requireTenant, type Role } from '@/lib/auth';
import { HttpError, forbidden, handleError, parseJson } from '@/lib/http';
import { LEDGER_METHODS, positiveRupees, rupeesSchema } from '@/lib/ledger';
import { ownedLedgerAccount } from '@/lib/tenant-scope';
import { writeTenantAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const bodySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('payment'),
    amount: positiveRupees,
    method: z.enum(LEDGER_METHODS),
    reference: z.string().trim().max(60).optional(),
    note: z.string().trim().max(200).optional(),
  }),
  z.object({
    type: z.literal('adjustment'),
    /** Positive adds to what they owe, negative lowers it (a write-off or a correction). */
    amount: rupeesSchema.refine((n) => n !== 0 && Math.abs(n) <= 10_000_000, 'Enter an amount other than zero'),
    note: z.string().trim().min(3, 'Say why, so the books make sense later').max(200),
  }),
]);

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Adds to an account's history. A payment is money received against what they owe: it can never be more than they owe
 * (a customer paying ahead is not supported), and the check and the insert are one statement so two people recording at
 * once cannot take more than is due. An adjustment (write-off or correction) is for owners and managers only and needs a reason.
 * Entries are never edited or deleted: a mistake is fixed with an adjustment.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const ctx = await requireTenant(ROLES.billing);
    const { tenantId, userId, userName } = ctx;
    const account = await ownedLedgerAccount(tenantId, params.id);
    const body = await parseJson(request, bodySchema);

    if (body.type === 'adjustment') {
      if (!(ROLES.manage as Role[]).includes(ctx.role as Role)) throw forbidden();
      const signed = body.amount.toFixed(2);
      const result = await db.execute(sql`
        insert into ledger_entries (tenant_id, account_id, kind, amount, note, recorded_by, recorded_by_user_id)
        values (${tenantId}, ${account.id}, 'adjustment', ${signed}::numeric, ${body.note}, ${userName}, ${userId})
        returning id
      `);
      const id = (result as unknown as { rows: { id: string }[] }).rows[0]?.id;
      void writeTenantAudit({ tenantId, actorUserId: userId, actorName: userName, action: 'ledger.adjustment', targetType: 'ledger_account', targetId: account.id, metadata: { amount: body.amount, note: body.note } });
      return NextResponse.json({ success: true, entryId: id }, { status: 201 });
    }

    const pay = body.amount.toFixed(2);
    const result = await db.execute(sql`
      with bal as (
        select coalesce(sum(amount), 0) as owed from ledger_entries
        where tenant_id = ${tenantId} and account_id = ${account.id}
      )
      insert into ledger_entries (tenant_id, account_id, kind, amount, method, reference, note, recorded_by, recorded_by_user_id)
      select ${tenantId}, ${account.id}, 'payment', -(${pay}::numeric), ${body.method}, ${body.reference || null}, ${body.note || null}, ${userName}, ${userId}
      from bal where bal.owed >= ${pay}::numeric
      returning id
    `);
    const id = (result as unknown as { rows: { id: string }[] }).rows[0]?.id;
    if (!id) {
      const [{ owed }] = (await db.execute(sql`select coalesce(sum(amount), 0) as owed from ledger_entries where tenant_id = ${tenantId} and account_id = ${account.id}`) as unknown as { rows: { owed: string }[] }).rows;
      const left = Number(owed);
      throw new HttpError(409, left > 0 ? `Only ${rupees(left)} is due on this account.` : 'Nothing is due on this account.');
    }
    return NextResponse.json({ success: true, entryId: id }, { status: 201 });
  } catch (error) {
    return handleError(error, 'Failed to record the entry');
  }
}

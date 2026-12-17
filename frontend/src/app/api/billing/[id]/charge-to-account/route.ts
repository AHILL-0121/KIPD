import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { ROLES, requireTenant, requireArea, type Role } from '@/lib/auth';
import { HttpError, forbidden, handleError, parseJson } from '@/lib/http';
import { ownedBill, ownedLedgerAccount } from '@/lib/tenant-scope';
import { writeTenantAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const schema = z.object({
  accountId: z.string().uuid(),
  /** Charge it even though it takes the customer past their credit limit. Owners and managers only. */
  overrideLimit: z.boolean().optional(),
});

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Puts what is still owed on a restaurant bill onto a regular customer's account, to be paid later. The bill and the
 * ledger change in one statement, so a bill is never on the account without being closed, or closed without being on it.
 * It is refused for an account that is switched off and, unless a manager overrides it, for anything that would take the
 * customer past their credit limit. A bill already part-paid puts only the rest on the account.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const ctx = await requireTenant(ROLES.billing);
    const { tenantId, userId, userName } = ctx;
    const { accountId, overrideLimit } = await parseJson(request, schema);

    const bill = await ownedBill(tenantId, params.id);
    const account = await ownedLedgerAccount(tenantId, accountId);
    if (bill.kind !== 'restaurant') throw new HttpError(409, 'Only a restaurant bill can be put on a customer account.');
    requireArea(ctx, 'restaurant');
    if (overrideLimit && !(ROLES.manage as Role[]).includes(ctx.role as Role)) throw forbidden();
    if (bill.status === 'on_account') throw new HttpError(409, 'This bill is already on a customer account.');
    if (bill.status === 'paid') throw new HttpError(409, 'This bill is already paid.');
    if (bill.status !== 'open' && bill.status !== 'partial') throw new HttpError(409, 'This bill cannot be put on an account.');
    if (!account.isActive) throw new HttpError(409, 'This customer account is switched off.');

    const owedPaise = Math.round((Number(bill.totalAmount) - Number(bill.paidAmount ?? 0)) * 100);
    if (owedPaise <= 0) throw new HttpError(409, 'Nothing is owed on this bill.');

    const result = await db.execute(sql`
      with bal as (
        select coalesce(sum(amount), 0) as owed from ledger_entries
        where tenant_id = ${tenantId} and account_id = ${account.id}
      ), moved as (
        update bills set status = 'on_account'
        where id = ${bill.id} and tenant_id = ${tenantId} and kind = 'restaurant' and status in ('open', 'partial')
          and (
            ${overrideLimit === true}
            or ${account.creditLimit === null}
            or (select owed from bal) + (total_amount - coalesce(paid_amount, 0)) <= ${account.creditLimit ?? '0'}::numeric
          )
        returning id, tenant_id, total_amount, paid_amount
      ), saved as (
        insert into ledger_entries (tenant_id, account_id, kind, amount, bill_id, recorded_by, recorded_by_user_id)
        select tenant_id, ${account.id}, 'charge', total_amount - coalesce(paid_amount, 0), id, ${userName}, ${userId} from moved
        returning id, amount
      )
      select saved.id as entry_id, saved.amount, (select owed from bal) + saved.amount as balance from saved
    `);
    const row = (result as unknown as { rows: { entry_id: string; amount: string; balance: string }[] }).rows[0];

    if (!row) {
      // Nothing was written. Say why, using the bill and account as they are now.
      const now = await ownedBill(tenantId, params.id);
      if (now.status === 'on_account') throw new HttpError(409, 'This bill is already on a customer account.');
      if (now.status !== 'open' && now.status !== 'partial') throw new HttpError(409, 'This bill was just settled, so it cannot be put on an account.');
      const [{ owed }] = (await db.execute(sql`select coalesce(sum(amount), 0) as owed from ledger_entries where tenant_id = ${tenantId} and account_id = ${account.id}`) as unknown as { rows: { owed: string }[] }).rows;
      throw new HttpError(409, `This would take ${account.name} over their credit limit of ${rupees(Number(account.creditLimit))}. They owe ${rupees(Number(owed))} already and this bill is ${rupees(owedPaise / 100)}.${(ROLES.manage as Role[]).includes(ctx.role as Role) ? ' You can charge it anyway.' : ' Ask a manager to approve it.'}`);
    }

    void writeTenantAudit({
      tenantId, actorUserId: userId, actorName: userName, action: 'ledger.charge', targetType: 'bill', targetId: bill.id,
      metadata: { accountId: account.id, amount: Number(row.amount), overrideLimit: overrideLimit === true },
    });
    return NextResponse.json({ success: true, entryId: row.entry_id, charged: Number(row.amount), accountName: account.name, balance: Number(row.balance) });
  } catch (error) {
    return handleError(error, 'Failed to put the bill on the account');
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { ledgerAccounts, ledgerEntries, tenants } from '@/db/schema';
import { ROLES, requireTenant, type Role } from '@/lib/auth';
import { HttpError, handleError, parseJson } from '@/lib/http';
import { ageEntries, accountInputSchema } from '@/lib/ledger';
import { actorResolver } from '@/lib/actors';
import { ownedLedgerAccount } from '@/lib/tenant-scope';
import { ensureShareToken } from '@/lib/ledger-share';
import { writeTenantAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/** What the customer ordered and what they were charged, from the bill the charge came from. */
function billSummary(bill: { id: string; totalAmount: string; paidAmount: string | null; itemsBreakdown: unknown; createdAt: Date }) {
  const r = (bill.itemsBreakdown ?? {}) as { items?: { name: string; qty: number; rate: number; amt: number }[]; subtotal?: number; cgst?: number; sgst?: number };
  const subtotal = Number(r.subtotal ?? 0);
  const tax = Number(r.cgst ?? 0) + Number(r.sgst ?? 0);
  return {
    id: bill.id,
    billedAt: bill.createdAt,
    items: (r.items ?? []).map((i) => ({ name: i.name, qty: i.qty, rate: i.rate, amt: i.amt })),
    subtotal,
    cgst: Number(r.cgst ?? 0),
    sgst: Number(r.sgst ?? 0),
    gstRate: subtotal > 0 ? Math.round((tax / subtotal) * 10000) / 100 : 0,
    total: Number(bill.totalAmount),
    paidEarlier: Number(bill.paidAmount ?? 0),
  };
}

/** One account: who they are, what they owe, how old it is, and every entry (newest first). */
export async function GET(_request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { tenantId, role } = await requireTenant(ROLES.billing);
    const account = await ownedLedgerAccount(tenantId, params.id);
    const [entries, [tenant]] = await Promise.all([
      db.query.ledgerEntries.findMany({
        where: and(eq(ledgerEntries.tenantId, tenantId), eq(ledgerEntries.accountId, account.id)),
        orderBy: [desc(ledgerEntries.createdAt)],
        with: { bill: { columns: { id: true, kind: true, totalAmount: true, paidAmount: true, itemsBreakdown: true, createdAt: true } } },
      }),
      db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    ]);
    const shareToken = account.shareToken ?? await ensureShareToken(tenantId, account.id);
    const who = await actorResolver(tenantId, entries.map((e) => e.recordedByUserId));
    const aging = ageEntries(entries);
    return NextResponse.json({
      canManage: (ROLES.manage as Role[]).includes(role as Role),
      shareToken,
      publicBaseUrl: process.env.NEXT_PUBLIC_APP_URL ?? null,
      account: {
        id: account.id,
        code: account.code,
        name: account.name,
        phone: account.phone,
        creditLimit: account.creditLimit === null ? null : Number(account.creditLimit),
        notes: account.notes,
        isActive: account.isActive,
        createdAt: account.createdAt,
      },
      businessName: tenant?.name ?? '',
      balance: aging.balance,
      daysOverdue: aging.daysOverdue,
      buckets: aging.buckets,
      entries: entries.map((e) => ({
        id: e.id,
        kind: e.kind,
        amount: Number(e.amount),
        billId: e.billId,
        method: e.method,
        reference: e.reference,
        note: e.note,
        recordedBy: who(e.recordedBy, e.recordedByUserId),
        createdAt: e.createdAt,
        bill: e.bill ? billSummary(e.bill) : null,
      })),
    });
  } catch (error) {
    return handleError(error, 'Failed to load the customer account');
  }
}

const patchSchema = accountInputSchema.partial().extend({ isActive: z.boolean().optional() });

/** Change a customer's details, credit limit, or switch the account off. Owners and managers only. */
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { tenantId, userId, userName } = await requireTenant(ROLES.manage);
    const account = await ownedLedgerAccount(tenantId, params.id);
    const body = await parseJson(request, patchSchema);
    const set: Partial<typeof ledgerAccounts.$inferInsert> = {};
    if (body.name !== undefined) set.name = body.name;
    if (body.phone !== undefined) set.phone = body.phone;
    if (body.creditLimit !== undefined) set.creditLimit = body.creditLimit == null ? null : body.creditLimit.toFixed(2);
    if (body.notes !== undefined) set.notes = body.notes || null;
    if (body.isActive !== undefined) set.isActive = body.isActive;
    if (Object.keys(set).length === 0) return NextResponse.json({ success: true });

    try {
      await db.update(ledgerAccounts).set(set).where(and(eq(ledgerAccounts.id, account.id), eq(ledgerAccounts.tenantId, tenantId)));
    } catch (err) {
      if (String((err as { message?: string; cause?: { message?: string } })?.cause?.message ?? (err as Error)?.message).includes('ledger_accounts_phone_uq')) {
        throw new HttpError(409, 'Another customer already has an account with this phone number.');
      }
      throw err;
    }
    void writeTenantAudit({ tenantId, actorUserId: userId, actorName: userName, action: 'ledger.account_update', targetType: 'ledger_account', targetId: account.id, metadata: { changed: Object.keys(set) } });
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleError(error, 'Failed to update the customer account');
  }
}

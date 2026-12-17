import { NextRequest, NextResponse } from 'next/server';
import { and, desc, eq, gte, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { bills, ledgerEntries, payments, refunds } from '@/db/schema';
import { ROLES, requireTenant } from '@/lib/auth';
import { handleError } from '@/lib/http';
import { actorLabel } from '@/lib/people';
import { actorResolver } from '@/lib/actors';

export const dynamic = 'force-dynamic';

type FinanceRange = '7d' | '30d' | '90d' | 'all';

function startDateFor(range: FinanceRange): Date | null {
  if (range === 'all') return null;
  const days = range === '7d' ? 7 : range === '90d' ? 90 : 30;
  return new Date(Date.now() - days * 86_400_000);
}

/**
 * Unified financial ledger aggregating hotel stays and restaurant bills, payments by method, and refunds.
 */
export async function GET(request: NextRequest) {
  try {
    const { tenantId } = await requireTenant(ROLES.manage);
    const param = request.nextUrl.searchParams.get('range') as FinanceRange | null;
    const range: FinanceRange = param && ['7d', '30d', '90d', 'all'].includes(param) ? param : '30d';
    const since = startDateFor(range);

    const billFilter = since
      ? and(eq(bills.tenantId, tenantId), ne(bills.status, 'void'), ne(bills.status, 'posted'), gte(bills.createdAt, since))
      : and(eq(bills.tenantId, tenantId), ne(bills.status, 'void'), ne(bills.status, 'posted'));

    const paymentFilter = since
      ? and(eq(payments.tenantId, tenantId), gte(payments.createdAt, since))
      : eq(payments.tenantId, tenantId);

    const refundFilter = since
      ? and(eq(refunds.tenantId, tenantId), gte(refunds.createdAt, since))
      : eq(refunds.tenantId, tenantId);

    // Money received from customers paying off their account. It is collected cash like any payment on a bill.
    const duesFilter = since
      ? and(eq(ledgerEntries.tenantId, tenantId), eq(ledgerEntries.kind, 'payment'), gte(ledgerEntries.createdAt, since))
      : and(eq(ledgerEntries.tenantId, tenantId), eq(ledgerEntries.kind, 'payment'));

    const [billRows, paymentRows, refundRows, duesRows, [{ accountDues }]] = await Promise.all([
      db.select().from(bills).where(billFilter),
      db.query.payments.findMany({
        where: paymentFilter,
        with: { bill: { with: { guest: true } } },
        orderBy: [desc(payments.createdAt)],
        limit: 100,
      }),
      db.query.refunds.findMany({
        where: refundFilter,
        with: { bill: { with: { guest: true } } },
        orderBy: [desc(refunds.createdAt)],
        limit: 50,
      }),
      db.query.ledgerEntries.findMany({
        where: duesFilter,
        with: { account: true },
        orderBy: [desc(ledgerEntries.createdAt)],
        limit: 100,
      }),
      // What customers owe right now: each account's balance, counting only accounts that owe something.
      db.select({ accountDues: sql<string>`coalesce(sum(owed), 0)` }).from(
        db.select({ owed: sql<string>`greatest(sum(${ledgerEntries.amount}), 0)`.as('owed') }).from(ledgerEntries)
          .where(eq(ledgerEntries.tenantId, tenantId)).groupBy(ledgerEntries.accountId).as('balances'),
      ),
    ]);

    const who = await actorResolver(tenantId, [...paymentRows.map((p) => p.receivedByUserId), ...duesRows.map((d) => d.recordedByUserId)]);
    const stayBills = billRows.filter((b) => b.kind === 'stay');
    const restBills = billRows.filter((b) => b.kind === 'restaurant');
    const sumNum = (vals: Array<string | null | undefined>) => vals.reduce((acc, v) => acc + Number(v ?? 0), 0);
    const round2 = (n: number) => Math.round(n * 100) / 100;

    const hotelBilled = round2(sumNum(stayBills.map((b) => b.totalAmount)));
    const hotelCollected = round2(sumNum(stayBills.map((b) => b.paidAmount)));
    const restaurantBilled = round2(sumNum(restBills.map((b) => b.totalAmount)));
    const restaurantCollected = round2(sumNum(restBills.map((b) => b.paidAmount)));
    const totalRefunded = round2(sumNum(refundRows.map((r) => r.amount)));
    // A negative ledger amount is money received, so flip its sign.
    const duesReceived = round2(duesRows.reduce((acc, d) => acc - Number(d.amount), 0));
    const totalCollected = round2(sumNum(paymentRows.map((p) => p.amount)) + duesReceived);
    const netCollected = round2(totalCollected - totalRefunded);
    // A bill put on a customer's account is no longer owed on the bill: what the customer owes is counted from the ledger.
    const unpaidOnBills = billRows.filter((b) => b.status !== 'on_account').reduce((acc, b) => acc + Number(b.totalAmount) - Number(b.paidAmount ?? 0), 0);
    const outstanding = round2(Math.max(0, unpaidOnBills) + Number(accountDues ?? 0));

    const methodMap = new Map<string, { method: string; amount: number; count: number }>();
    for (const p of paymentRows) {
      const curr = methodMap.get(p.method) ?? { method: p.method, amount: 0, count: 0 };
      curr.amount = round2(curr.amount + Number(p.amount));
      curr.count += 1;
      methodMap.set(p.method, curr);
    }

    if (duesReceived > 0) {
      for (const d of duesRows) {
        const curr = methodMap.get(d.method ?? 'cash') ?? { method: d.method ?? 'cash', amount: 0, count: 0 };
        curr.amount = round2(curr.amount - Number(d.amount));
        curr.count += 1;
        methodMap.set(curr.method, curr);
      }
    }

    const ledger = [
      ...paymentRows.map((p) => ({
        id: p.id,
        entryType: 'payment' as const,
        kind: p.bill?.kind ?? 'restaurant',
        guestName: p.bill?.guest?.name ?? 'Walk-in Guest',
        billId: p.billId,
        amount: Number(p.amount),
        method: p.method,
        reference: p.reference,
        receivedBy: who(p.receivedBy, p.receivedByUserId),
        note: p.note,
        createdAt: p.createdAt,
      })),
      ...duesRows.map((d) => ({
        id: d.id,
        entryType: 'payment' as const,
        kind: 'restaurant' as const,
        guestName: `${d.account?.name ?? 'Customer'} (account)`,
        billId: null as string | null,
        amount: -Number(d.amount),
        method: d.method ?? 'cash',
        reference: d.reference,
        receivedBy: who(d.recordedBy, d.recordedByUserId),
        note: d.note,
        createdAt: d.createdAt,
      })),
      ...refundRows.map((r) => ({
        id: r.id,
        entryType: 'refund' as const,
        kind: r.bill?.kind ?? 'stay',
        guestName: r.bill?.guest?.name ?? 'Guest',
        billId: r.billId,
        amount: -Number(r.amount),
        method: r.method,
        reference: r.reference,
        receivedBy: actorLabel(r.processedBy),
        note: r.reason,
        createdAt: r.createdAt,
      })),
    ]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 50);

    return NextResponse.json({
      range,
      summary: {
        hotelBilled,
        hotelCollected,
        restaurantBilled,
        restaurantCollected,
        totalCollected,
        duesReceived,
        accountDues: round2(Number(accountDues ?? 0)),
        totalRefunded,
        netCollected,
        outstanding,
      },
      byMethod: Array.from(methodMap.values()).sort((a, b) => b.amount - a.amount),
      ledger,
    });
  } catch (error) {
    return handleError(error, 'Failed to fetch financial ledger');
  }
}

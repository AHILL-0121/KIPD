import { NextRequest, NextResponse } from 'next/server';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { ledgerAccounts, ledgerEntries, tenants } from '@/db/schema';
import { notFound, handleError } from '@/lib/http';
import { enforceRateLimit } from '@/lib/rate-limit';
import { SHARE_TOKEN, maskPhone } from '@/lib/ledger-share';
import { toPaise } from '@/lib/ledger';
import { parsePaymentSettings } from '@/lib/payment-settings';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * A customer's own statement, opened from the link sent to them. The token is the only key, so everything here is
 * limited to what the customer may see about themselves: no staff names, no internal notes, no ids, a masked phone.
 */
export async function GET(request: NextRequest, { params }: { params: { token: string } }) {
  try {
    await enforceRateLimit(request, 'pub-ledger', 40, 60);
    if (!SHARE_TOKEN.test(params.token)) throw notFound('Statement');

    const [account] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.shareToken, params.token)).limit(1);
    if (!account) throw notFound('Statement');
    const [tenant] = await db.select({ name: tenants.name, status: tenants.status, deletedAt: tenants.deletedAt, paymentSettings: tenants.paymentSettings })
      .from(tenants).where(eq(tenants.id, account.tenantId)).limit(1);
    if (!tenant || tenant.deletedAt || tenant.status !== 'active') throw notFound('Statement');

    const entries = await db.query.ledgerEntries.findMany({
      where: and(eq(ledgerEntries.tenantId, account.tenantId), eq(ledgerEntries.accountId, account.id)),
      orderBy: [asc(ledgerEntries.createdAt), asc(ledgerEntries.id)],
      with: { bill: { columns: { itemsBreakdown: true, totalAmount: true, paidAmount: true } } },
    });

    let running = 0;
    let billed = 0;
    let paid = 0;
    const rows = entries.map((e) => {
      const paise = toPaise(e.amount);
      running += paise;
      if (e.kind === 'charge') billed += paise;
      if (e.kind === 'payment') paid -= paise;
      const r = (e.bill?.itemsBreakdown ?? {}) as { items?: { name: string; qty: number; rate: number; amt: number }[]; subtotal?: number; cgst?: number; sgst?: number };
      const subtotal = Number(r.subtotal ?? 0);
      const tax = Number(r.cgst ?? 0) + Number(r.sgst ?? 0);
      return {
        id: e.id,
        kind: e.kind,
        at: e.createdAt,
        amount: paise / 100,
        balanceAfter: running / 100,
        method: e.kind === 'payment' ? e.method : null,
        bill: e.kind === 'charge' && e.bill ? {
          items: (r.items ?? []).map((i) => ({ name: i.name, qty: i.qty, rate: i.rate, amt: i.amt })),
          subtotal,
          cgst: Number(r.cgst ?? 0),
          sgst: Number(r.sgst ?? 0),
          gstRate: subtotal > 0 ? Math.round((tax / subtotal) * 10000) / 100 : 0,
          total: Number(e.bill.totalAmount),
          paidEarlier: Number(e.bill.paidAmount ?? 0),
        } : null,
      };
    });

    const pay = parsePaymentSettings(tenant.paymentSettings);
    const res = NextResponse.json({
      businessName: tenant.name,
      customer: { name: account.name, code: account.code, phone: maskPhone(account.phone) },
      generatedAt: new Date().toISOString(),
      balance: running / 100,
      totalBilled: billed / 100,
      totalPaid: paid / 100,
      entries: rows,
      upi: pay.directUpiQr && pay.upiId ? { id: pay.upiId, name: pay.upiName || tenant.name } : null,
    });
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
  } catch (error) {
    return handleError(error, 'Could not load this statement');
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { bills, guests, ledgerAccounts, ledgerEntries } from '@/db/schema';
import { ROLES, requireTenant, requireArea } from '@/lib/auth';
import { HttpError, badRequest, forbidden, handleError, parseJson } from '@/lib/http';
import { ownedBill, ownedBooking } from '@/lib/tenant-scope';
import { nightsBetween } from '@/lib/stay-bill';
import { MANUAL_METHODS, getPaymentSettings } from '@/lib/payment-settings';
import { closePaymentQr, createPaymentLink, createPaymentQr } from '@/lib/razorpay';
import { getRazorpayAccount } from '@/lib/razorpay-account';
import { actorResolver } from '@/lib/actors';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const createSchema = z.object({
  bookingId: z.string().uuid(),
  items: z.array(z.object({
    amount: z.coerce.number().min(0).max(10_000_000),
    quantity: z.number().int().min(1).max(1000),
  })).min(1).max(200),
});

/** Money in rupees with at most two decimals, as whole paise (so 0.1 + 0.2 style rounding can never leak in). */
const paise = z.coerce.number().positive().max(10_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Use at most two decimal places');

// 'razorpay' creates an online payment link and 'razorpay_qr' a UPI QR to scan; the money is recorded only when Razorpay's webhook confirms it was paid.
// Every other method is money a person received and is recording here: cash, UPI, a card machine, or a bank transfer.
const paySchema = z.object({
  billId: z.string().uuid(),
  paymentMethod: z.enum([...MANUAL_METHODS, 'razorpay', 'razorpay_qr']).optional().default('cash'),
  /** Defaults to everything still owed. Less than that is a part payment (a deposit, for example). */
  amount: paise.optional(),
  reference: z.string().trim().max(60).optional(),
  note: z.string().trim().max(200).optional(),
});

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireTenant(ROLES.billing);
    const { tenantId, timezone } = ctx;
    const kind = request.nextUrl.searchParams.get('kind');
    if (kind && kind !== 'stay' && kind !== 'restaurant') throw badRequest('kind must be stay or restaurant');
    if (ctx.role === 'cashier' && kind !== 'restaurant') throw forbidden();
    if (kind === 'stay') requireArea(ctx, 'hotel');
    if (kind === 'restaurant') requireArea(ctx, 'restaurant');

    // Scoped in SQL: only bills of this tenant ever leave the database. Voided bills (cancelled bookings) are not listed.
    const tenantBills = await db.query.bills.findMany({
      where: (b) => and(eq(b.tenantId, tenantId), inArray(b.status, ['open', 'partial', 'paid', 'on_account']), kind ? eq(b.kind, kind) : undefined),
      with: { guest: true, booking: { with: { room: true } }, payments: true },
      orderBy: (b, { desc }) => [desc(b.createdAt)],
    });

    // Bills put on a customer's account: which account each went to.
    const onAccountIds = tenantBills.filter((b) => b.status === 'on_account').map((b) => b.id);
    const charges = onAccountIds.length
      ? await db.select({ billId: ledgerEntries.billId, accountId: ledgerAccounts.id, name: ledgerAccounts.name })
          .from(ledgerEntries)
          .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.tenantId, ledgerEntries.tenantId), eq(ledgerAccounts.id, ledgerEntries.accountId)))
          .where(and(eq(ledgerEntries.tenantId, tenantId), eq(ledgerEntries.kind, 'charge'), inArray(ledgerEntries.billId, onAccountIds)))
      : [];
    const who = await actorResolver(tenantId, tenantBills.flatMap((b) => b.payments.map((p) => p.receivedByUserId)));
    const accountOf = new Map(charges.map((c) => [c.billId, { id: c.accountId, name: c.name }]));

    return NextResponse.json(tenantBills.map((bill) => ({
      id: bill.id,
      kind: bill.kind,
      guestName: bill.guest?.name || 'Walk-in Guest',
      totalAmount: Number(bill.totalAmount),
      paidAmount: Number(bill.paidAmount) || 0,
      status: bill.status,
      createdAt: bill.createdAt,
      settledAt: bill.settledAt,
      account: accountOf.get(bill.id) ?? null,
      receipt: bill.itemsBreakdown || null,
      invoiceNumber: bill.invoiceNumber ?? null,
      stay: bill.booking ? {
        roomNumber: bill.booking.room?.roomNumber ?? null,
        checkIn: bill.booking.checkInDate,
        checkOut: bill.booking.checkOutDate,
        nights: nightsBetween(bill.booking.checkInDate, bill.booking.checkOutDate, timezone),
        bookingStatus: bill.booking.status,
      } : null,
      payments: bill.payments
        .slice()
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((p) => ({ id: p.id, amount: Number(p.amount), method: p.method, reference: p.reference, receivedBy: who(p.receivedBy, p.receivedByUserId), note: p.note, createdAt: p.createdAt })),
      items: [],
    })));
  } catch (error) {
    return handleError(error, 'Failed to fetch bills');
  }
}

// Raises a stay bill by hand. Bills for stays normally open on their own when a booking is confirmed.
export async function POST(request: NextRequest) {
  try {
    const { tenantId } = await requireTenant(ROLES.frontDesk, 'hotel');
    const { bookingId, items } = await parseJson(request, createSchema);

    // The booking must be in one of this tenant's properties.
    const booking = await ownedBooking(tenantId, bookingId);

    const total = items.reduce((sum, i) => sum + Math.round(i.amount * 100) * i.quantity, 0);
    const [bill] = await db.insert(bills).values({
      tenantId,
      guestId: booking.guestId,
      bookingId: booking.id,
      kind: 'stay',
      totalAmount: (total / 100).toFixed(2),
      status: 'open',
    }).onConflictDoNothing().returning();
    if (!bill) throw new HttpError(409, 'This booking already has a bill.');

    return NextResponse.json({ success: true, bill });
  } catch (error) {
    return handleError(error, 'Failed to create bill');
  }
}

// Record a payment against a bill. A part payment leaves the bill open as "partial"; paying the last of it closes it.
export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requireTenant(ROLES.billing);
    const { tenantId, userId, userName } = ctx;
    const { billId, paymentMethod, amount, reference, note } = await parseJson(request, paySchema);

    const bill = await ownedBill(tenantId, billId);
    if (ctx.role === 'cashier' && bill.kind !== 'restaurant') throw forbidden();
    if (bill.kind === 'stay') requireArea(ctx, 'hotel');
    if (bill.kind === 'restaurant') requireArea(ctx, 'restaurant');
    if (bill.status === 'paid') throw new HttpError(409, 'This bill is already paid');
    if (bill.status === 'void') throw new HttpError(409, 'This bill was cancelled with its booking');

    // The property decides which ways staff may record a payment, and whether online links are on.
    const settings = await getPaymentSettings(tenantId);
    const owedPaise = Math.round((Number(bill.totalAmount) - Number(bill.paidAmount ?? 0)) * 100);

    // Online payment: make a Razorpay link for the amount (part payments included) and hand it back to share.
    // Nothing is recorded yet. The payment is added when Razorpay's webhook says it was paid.
    if (paymentMethod === 'razorpay' || paymentMethod === 'razorpay_qr') {
      if (!settings.onlinePayments) throw new HttpError(409, 'Online payments are switched off in Settings.');
      // This business's own Razorpay account. Without its webhook secret a paid link could never mark the bill paid.
      const account = await getRazorpayAccount(tenantId);
      if (!account?.webhookSecret) throw new HttpError(503, 'Online payments are not set up yet. Connect Razorpay in Settings > Payments.');
      const wantPaise = amount === undefined ? owedPaise : Math.round(amount * 100);
      if (wantPaise > owedPaise) throw new HttpError(409, `Only ${rupees(owedPaise / 100)} is still owed on this bill.`);
      const [guest] = bill.guestId ? await db.select().from(guests).where(and(eq(guests.id, bill.guestId), eq(guests.tenantId, tenantId))).limit(1) : [];
      if (paymentMethod === 'razorpay_qr') {
        const qr = await createPaymentQr(account, {
          amountPaise: wantPaise,
          description: note || (bill.kind === 'restaurant' ? 'Payment for your restaurant bill' : 'Payment for your stay'),
          billId: bill.id,
          tenantId,
        });
        return NextResponse.json({ success: true, paymentQr: qr });
      }
      const link = await createPaymentLink(account, {
        amountPaise: wantPaise,
        description: note || (bill.kind === 'restaurant' ? 'Payment for your restaurant bill' : 'Payment for your stay'),
        billId: bill.id,
        tenantId,
        customer: { name: guest?.name, email: guest?.email, phone: guest?.phone },
      });
      return NextResponse.json({ success: true, paymentLink: link });
    }

    if (!(settings.manualMethods as string[]).includes(paymentMethod ?? 'cash')) {
      throw new HttpError(409, 'This way of paying is switched off in Settings.');
    }

    // Money someone received. One statement adds the payment AND moves the bill (paid amount, status, settled time),
    // and only when the amount still fits within what is owed, so two people recording at once cannot overpay a bill.
    const cents = amount === undefined ? owedPaise : Math.round(amount * 100);
    const pay = (cents / 100).toFixed(2);
    const result = await db.execute(sql`
      with moved as (
        update bills set
          paid_amount = coalesce(paid_amount, 0) + ${pay}::numeric,
          status = case when coalesce(paid_amount, 0) + ${pay}::numeric >= total_amount then 'paid' else 'partial' end,
          settled_at = case when coalesce(paid_amount, 0) + ${pay}::numeric >= total_amount then now() else settled_at end
        where id = ${bill.id} and tenant_id = ${tenantId}
          and status in ('open', 'partial')
          and coalesce(paid_amount, 0) + ${pay}::numeric <= total_amount
        returning id, tenant_id, total_amount, paid_amount, status
      ), saved as (
        insert into payments (tenant_id, bill_id, amount, method, reference, received_by, received_by_user_id, note)
        select tenant_id, id, ${pay}::numeric, ${paymentMethod}, ${reference || null}, ${userName}, ${userId}, ${note || null} from moved
        returning id
      )
      select moved.id as bill_id, moved.total_amount, moved.paid_amount, moved.status, saved.id as payment_id from moved, saved
    `);
    const row = (result as unknown as { rows: { bill_id: string; total_amount: string; paid_amount: string; status: string; payment_id: string }[] }).rows[0];

    if (!row) {
      // Nothing was written. Say why, using the bill as it is now (someone else may have just paid it).
      const now = await ownedBill(tenantId, billId);
      if (now.status === 'paid') throw new HttpError(409, 'This bill is already paid');
      if (now.status === 'void') throw new HttpError(409, 'This bill was cancelled with its booking');
      const left = Number(now.totalAmount) - Number(now.paidAmount ?? 0);
      throw new HttpError(409, `Only ${rupees(left)} is still owed on this bill.`);
    }

    return NextResponse.json({
      success: true,
      paymentId: row.payment_id,
      bill: { id: row.bill_id, status: row.status, totalAmount: Number(row.total_amount), paidAmount: Number(row.paid_amount) },
    });
  } catch (error) {
    return handleError(error, 'Failed to process payment');
  }
}

// Staff closed the payment dialog without waiting for the QR to be paid: stop it taking money.
export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requireTenant(ROLES.billing);
    if (ctx.role === 'cashier') requireArea(ctx, 'restaurant');
    const qrId = request.nextUrl.searchParams.get('qr') ?? '';
    const closed = await closePaymentQr(await getRazorpayAccount(ctx.tenantId), qrId, ctx.tenantId);
    return NextResponse.json({ success: true, closed });
  } catch (error) {
    return handleError(error, 'Failed to close the QR code');
  }
}

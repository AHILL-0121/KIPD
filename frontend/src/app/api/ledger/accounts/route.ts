import { NextRequest, NextResponse } from 'next/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { ledgerAccounts, ledgerEntries } from '@/db/schema';
import { ROLES, requireTenant, type Role } from '@/lib/auth';
import { HttpError, handleError, parseJson } from '@/lib/http';
import { ageEntries, accountInputSchema } from '@/lib/ledger';
import { writeTenantAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * Every customer account with what it owes. Whoever takes payments may read, because the cashier picks the account
 * when charging a bill. `?filter=due` keeps only accounts that owe money, oldest dues first.
 */
export async function GET(request: NextRequest) {
  try {
    const { tenantId, role } = await requireTenant(ROLES.billing);
    const filter = request.nextUrl.searchParams.get('filter');
    const q = (request.nextUrl.searchParams.get('q') ?? '').trim().toLowerCase();

    const rows = await db.select({
      id: ledgerAccounts.id,
      code: ledgerAccounts.code,
      name: ledgerAccounts.name,
      phone: ledgerAccounts.phone,
      creditLimit: ledgerAccounts.creditLimit,
      notes: ledgerAccounts.notes,
      isActive: ledgerAccounts.isActive,
      createdAt: ledgerAccounts.createdAt,
      balance: sql<string>`coalesce(sum(${ledgerEntries.amount}), 0)`,
      lastActivityAt: sql<Date | null>`max(${ledgerEntries.createdAt})`,
    })
      .from(ledgerAccounts)
      .leftJoin(ledgerEntries, and(eq(ledgerEntries.tenantId, ledgerAccounts.tenantId), eq(ledgerEntries.accountId, ledgerAccounts.id)))
      .where(eq(ledgerAccounts.tenantId, tenantId))
      .groupBy(ledgerAccounts.id);

    // How old the unpaid charges are, only for accounts that owe something.
    const owing = rows.filter((r) => Number(r.balance) > 0).map((r) => r.id);
    const entries = owing.length
      ? await db.select({ accountId: ledgerEntries.accountId, amount: ledgerEntries.amount, createdAt: ledgerEntries.createdAt })
          .from(ledgerEntries).where(and(eq(ledgerEntries.tenantId, tenantId), inArray(ledgerEntries.accountId, owing)))
      : [];
    const byAccount = new Map<string, typeof entries>();
    for (const e of entries) byAccount.set(e.accountId, [...(byAccount.get(e.accountId) ?? []), e]);

    let list = rows.map((r) => {
      const aging = Number(r.balance) > 0 ? ageEntries(byAccount.get(r.id) ?? []) : null;
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        phone: r.phone,
        creditLimit: r.creditLimit === null ? null : Number(r.creditLimit),
        notes: r.notes,
        isActive: r.isActive,
        createdAt: r.createdAt,
        balance: Number(r.balance),
        lastActivityAt: r.lastActivityAt,
        daysOverdue: aging?.daysOverdue ?? 0,
        oldestDueAt: aging?.oldestDueAt ?? null,
      };
    });

    if (filter === 'due') list = list.filter((a) => a.balance > 0);
    if (q) list = list.filter((a) => a.name.toLowerCase().includes(q) || String(a.code) === q || a.phone.includes(q.replace(/\D/g, '') || '\u0000'));
    list.sort(filter === 'due'
      ? (a, b) => b.daysOverdue - a.daysOverdue || b.balance - a.balance
      : (a, b) => a.name.localeCompare(b.name));

    const totals = rows.reduce((t, r) => {
      const b = Number(r.balance);
      return { totalDue: t.totalDue + Math.max(b, 0), accountsOwing: t.accountsOwing + (b > 0 ? 1 : 0) };
    }, { totalDue: 0, accountsOwing: 0 });

    return NextResponse.json({ canManage: (ROLES.manage as Role[]).includes(role as Role), accounts: list, totalDue: Math.round(totals.totalDue * 100) / 100, accountsOwing: totals.accountsOwing });
  } catch (error) {
    return handleError(error, 'Failed to load customer accounts');
  }
}

/** Opens an account for a regular customer. The phone number is the key: one account per number. */
export async function POST(request: NextRequest) {
  try {
    const { tenantId, userId, userName } = await requireTenant(ROLES.billing);
    const body = await parseJson(request, accountInputSchema);
    // The customer ID is the next free 4-digit number for this business. Two people adding a customer at the same moment
    // can pick the same number: the unique index refuses the second, which simply tries again with the next one.
    const limit = body.creditLimit == null ? null : body.creditLimit.toFixed(2);
    let created: { id: string; code: number; name: string; phone: string } | undefined;
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      try {
        const result = await db.execute(sql`
          insert into ledger_accounts (tenant_id, code, name, phone, credit_limit, notes)
          select ${tenantId}, coalesce(max(code), 1000) + 1, ${body.name}, ${body.phone}, ${limit}::numeric, ${body.notes || null}
          from ledger_accounts where tenant_id = ${tenantId}
          having coalesce(max(code), 1000) + 1 <= 9999
          on conflict (tenant_id, phone) do nothing
          returning id, code, name, phone
        `);
        created = (result as unknown as { rows: { id: string; code: number; name: string; phone: string }[] }).rows[0];
        if (!created) break; // the phone number is taken, or every ID is used
      } catch (err) {
        const text = String((err as { cause?: { message?: string } })?.cause?.message ?? (err as Error)?.message);
        if (!text.includes('ledger_accounts_code_uq')) throw err;
      }
    }
    if (!created) {
      const [taken] = await db.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.phone, body.phone))).limit(1);
      throw new HttpError(409, taken ? 'A customer with this phone number already has an account.' : 'All 4-digit customer IDs are in use. Switch off accounts you no longer need or contact support.');
    }
    void writeTenantAudit({ tenantId, actorUserId: userId, actorName: userName, action: 'ledger.account_create', targetType: 'ledger_account', targetId: created.id, metadata: { name: created.name, code: created.code } });
    return NextResponse.json({ success: true, account: { id: created.id, code: created.code, name: created.name, phone: created.phone } }, { status: 201 });
  } catch (error) {
    return handleError(error, 'Failed to create customer account');
  }
}

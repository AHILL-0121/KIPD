import { beforeEach, describe, expect, it } from 'vitest';
import * as accountsApi from '@/app/api/ledger/accounts/route';
import * as accountApi from '@/app/api/ledger/accounts/[id]/route';
import * as entriesApi from '@/app/api/ledger/accounts/[id]/entries/route';
import * as chargeApi from '@/app/api/billing/[id]/charge-to-account/route';
import * as billing from '@/app/api/billing/route';
import * as finance from '@/app/api/finance/route';
import * as kitchenApi from '@/app/api/settings/kitchen/route';
import * as kdsApi from '@/app/api/kds/[outletId]/route';
import * as tenantInfo from '@/app/api/tenant/info/route';
import * as publicStatement from '@/app/api/public/ledger/[token]/route';
import * as shareApi from '@/app/api/ledger/accounts/[id]/share/route';
import * as dashboardStats from '@/app/api/dashboard/stats/route';
import * as settleTab from '@/app/api/orders/settle-tab/route';
import * as taxApi from '@/app/api/settings/tax/route';
import { actorLabel, displayName } from '@/lib/people';
import { ageEntries, normalizePhone, statementMessage, whatsappLink } from '@/lib/ledger';
import { canMarkServed } from '@/lib/order-status';
import { visibleNav, canOpen, landingFor } from '@/lib/dashboard-nav';
import { call, ids, loginAs, q, resetAndSeed } from './helpers/harness';

const A = ids.A, B = ids.B;
beforeEach(resetAndSeed);

const create = (body: Record<string, unknown>) => call(accountsApi.POST, 'POST', '/api/ledger/accounts', { body });
const charge = (billId: string, body: Record<string, unknown>) =>
  call(chargeApi.POST, 'POST', `/api/billing/${billId}/charge-to-account`, { params: { id: billId }, body });
const entry = (accountId: string, body: Record<string, unknown>) =>
  call(entriesApi.POST, 'POST', `/api/ledger/accounts/${accountId}/entries`, { params: { id: accountId }, body });
const detail = (accountId: string) => call(accountApi.GET, 'GET', `/api/ledger/accounts/${accountId}`, { params: { id: accountId } });

async function newAccount(extra: Record<string, unknown> = {}) {
  loginAs('frontA');
  const r = await create({ name: 'Ravi Kumar', phone: '98765 43210', ...extra });
  expect(r.status).toBe(201);
  return r.json.account.id as string;
}

/* ───────── the maths and wording ───────── */
describe('ledger helpers', () => {
  it('one customer is one phone number, however it is typed', () => {
    expect(normalizePhone('98765 43210')).toBe('9876543210');
    expect(normalizePhone('+91 98765-43210')).toBe('9876543210');
    expect(normalizePhone('09876543210')).toBe('9876543210');
  });

  const day = (n: number) => new Date(Date.UTC(2031, 0, 1) + n * 86_400_000);
  const now = day(100);

  it('payments settle the oldest charges first, and the rest is aged', () => {
    const aging = ageEntries([
      { amount: 1000, createdAt: day(0) },    // 100 days old
      { amount: 500, createdAt: day(50) },    // 50 days old
      { amount: -1200, createdAt: day(60) },  // clears the first 1000 and 200 of the second
      { amount: 300, createdAt: day(90) },    // 10 days old
    ], now);
    expect(aging.balance).toBe(600);
    expect(aging.buckets).toEqual({ current: 300, days31to60: 300, days61to90: 0, over90: 0 });
    expect(aging.oldestDueAt?.toISOString()).toBe(day(50).toISOString());
    expect(aging.daysOverdue).toBe(50);
    expect(aging.buckets.current + aging.buckets.days31to60 + aging.buckets.days61to90 + aging.buckets.over90).toBe(aging.balance);
  });

  it('reads entries in time order whatever order they arrive in, and a settled account owes nothing', () => {
    const aging = ageEntries([{ amount: -500, createdAt: day(10) }, { amount: 500, createdAt: day(0) }], now);
    expect(aging).toMatchObject({ balance: 0, oldestDueAt: null, daysOverdue: 0 });
  });

  it('money paid ahead is credit that absorbs the next charge', () => {
    const aging = ageEntries([{ amount: -200, createdAt: day(0) }, { amount: 500, createdAt: day(10) }], now);
    expect(aging.balance).toBe(300);
    expect(aging.buckets.days61to90).toBe(300); // the charge is 90 days old
  });

  it('writes a reminder with the balance and recent activity, and a link that opens WhatsApp', () => {
    const text = statementMessage({
      businessName: 'Sunrise Cafe', customerName: 'Ravi', balance: 680,
      entries: [{ kind: 'charge', amount: 1180, createdAt: day(1) }, { kind: 'payment', amount: -500, createdAt: day(2) }],
    });
    expect(text).toContain('Hello Ravi,');
    expect(text).toContain('outstanding balance at Sunrise Cafe is ₹680');
    expect(text).toContain('Bill  +₹1,180');
    expect(text).toContain('Payment received  -₹500');
    expect(whatsappLink('98765 43210', 'hi there')).toBe('https://wa.me/919876543210?text=hi%20there');
    expect(statementMessage({ businessName: 'X', customerName: 'Ravi', balance: 0, entries: [] })).toContain('fully settled');
  });
});

/* ───────── accounts ───────── */
describe('opening and finding customer accounts', () => {
  it('billing staff open an account; a repeat phone number is refused; waiters and other tenants are kept out', async () => {
    const id = await newAccount({ creditLimit: 5000 });
    const dup = await create({ name: 'Someone Else', phone: '+91 9876543210' });
    expect(dup.status).toBe(409);

    const bad = await create({ name: 'No Number', phone: '12345' });
    expect(bad.status).toBe(400);

    loginAs('waiterA');
    expect((await create({ name: 'X', phone: '9000000001' })).status).toBe(403);
    expect((await call(accountsApi.GET, 'GET', '/api/ledger/accounts')).status).toBe(403);

    loginAs('ownerB');
    expect((await detail(id)).status).toBe(404); // another business's customer does not exist here
    expect((await call(accountsApi.GET, 'GET', '/api/ledger/accounts')).json.accounts).toEqual([]);
    expect((await create({ name: 'Ravi Kumar', phone: '9876543210' })).status).toBe(201); // same number, different business: fine
  });

  it('lists balances, and ?filter=due keeps only those who owe', async () => {
    const ravi = await newAccount();
    loginAs('frontA');
    await create({ name: 'Asha', phone: '9000000002' });
    expect((await charge(A.bill, { accountId: ravi })).status).toBe(200);

    const all = await call(accountsApi.GET, 'GET', '/api/ledger/accounts');
    expect(all.json.accounts.map((a: { name: string }) => a.name)).toEqual(['Asha', 'Ravi Kumar']);
    expect(all.json.totalDue).toBe(1180);
    expect(all.json.accountsOwing).toBe(1);

    const due = await call(accountsApi.GET, 'GET', '/api/ledger/accounts?filter=due');
    expect(due.json.accounts.map((a: { name: string }) => a.name)).toEqual(['Ravi Kumar']);
  });
});

describe('4-digit customer IDs', () => {
  it('are handed out in order from 1001, separately for each business, and can be searched', async () => {
    loginAs('frontA');
    const first = await create({ name: 'Ravi Kumar', phone: '9876543210' });
    const second = await create({ name: 'Asha', phone: '9000000002' });
    expect(first.json.account.code).toBe(1001);
    expect(second.json.account.code).toBe(1002);

    // a refused duplicate does not use up a number
    expect((await create({ name: 'Again', phone: '9876543210' })).status).toBe(409);
    expect((await create({ name: 'Third', phone: '9000000003' })).json.account.code).toBe(1003);

    loginAs('ownerB');
    expect((await create({ name: 'B Customer', phone: '9111111111' })).json.account.code).toBe(1001);

    loginAs('frontA');
    const found = await call(accountsApi.GET, 'GET', '/api/ledger/accounts?q=1002');
    expect(found.json.accounts.map((a: { name: string }) => a.name)).toEqual(['Asha']);
    expect((await detail(first.json.account.id)).json.account.code).toBe(1001);
  });

  it('cannot be changed by editing a customer, and the database keeps them to 4 digits and unique', async () => {
    const id = await newAccount();
    loginAs('managerA');
    await call(accountApi.PATCH, 'PATCH', `/api/ledger/accounts/${id}`, { params: { id }, body: { code: 5555, name: 'Ravi K' } });
    expect((await detail(id)).json.account.code).toBe(1001);
    await expect(q(`update ledger_accounts set code = 99 where id = '${id}'`)).rejects.toThrow();
    await create({ name: 'Asha', phone: '9000000002' });
    await expect(q(`update ledger_accounts set code = 1001 where phone = '9000000002'`)).rejects.toThrow();
  });

  it('say so clearly when all 9000 are used', async () => {
    await newAccount();
    await q(`update ledger_accounts set code = 9999 where tenant_id = '${A.tenant}'`);
    const full = await create({ name: 'One Too Many', phone: '9000000004' });
    expect(full.status).toBe(409);
    expect(full.json.error).toMatch(/4-digit customer IDs are in use/);
  });
});

/* ───────── charging a bill ───────── */
describe('charging a bill to a customer account', () => {
  it('closes the bill as on account, adds one charge, and cannot be done twice', async () => {
    const id = await newAccount();
    const r = await charge(A.bill, { accountId: id });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ charged: 1180, balance: 1180, accountName: 'Ravi Kumar' });

    expect((await q(`select status from bills where id = '${A.bill}'`))[0]).toMatchObject({ status: 'on_account' });
    expect((await detail(id)).json.balance).toBe(1180);

    expect((await charge(A.bill, { accountId: id })).status).toBe(409);
    expect(await q(`select 1 from ledger_entries where kind = 'charge'`)).toHaveLength(1);

    // It appears in the bill list with the account it went to, and is no longer "owed" on the bill.
    const listed = (await call(billing.GET, 'GET', '/api/billing?kind=restaurant')).json.find((b: { id: string }) => b.id === A.bill);
    expect(listed).toMatchObject({ status: 'on_account', account: { id, name: 'Ravi Kumar' } });
  });

  it('puts only the unpaid rest of a part-paid bill on the account', async () => {
    const id = await newAccount();
    const paid = await call(billing.PATCH, 'PATCH', '/api/billing', { body: { billId: A.bill, paymentMethod: 'cash', amount: 500 } });
    expect(paid.status).toBe(200);
    const r = await charge(A.bill, { accountId: id });
    expect(r.json.charged).toBe(680);
  });

  it('refuses a paid bill, a switched-off account, a stay bill, and another business\'s bill or account', async () => {
    const id = await newAccount();
    await call(billing.PATCH, 'PATCH', '/api/billing', { body: { billId: A.bill, paymentMethod: 'cash' } });
    expect((await charge(A.bill, { accountId: id })).status).toBe(409); // already paid

    await q(`update bills set status = 'open', paid_amount = 0 where id = '${A.bill}'`);
    loginAs('managerA');
    await call(accountApi.PATCH, 'PATCH', `/api/ledger/accounts/${id}`, { params: { id }, body: { isActive: false } });
    loginAs('frontA');
    expect((await charge(A.bill, { accountId: id })).status).toBe(409); // switched off
    expect((await q(`select status from bills where id = '${A.bill}'`))[0]).toMatchObject({ status: 'open' });

    loginAs('ownerB');
    const bAccount = (await create({ name: 'B Customer', phone: '9111111111' })).json.account.id;
    loginAs('ownerA');
    expect((await charge(A.bill, { accountId: bAccount })).status).toBe(404); // not A's customer
    loginAs('ownerB');
    expect((await charge(A.bill, { accountId: bAccount })).status).toBe(404); // not B's bill
  });

  it('stops at the credit limit; only a manager can charge past it', async () => {
    const id = await newAccount({ creditLimit: 1000 });
    const refused = await charge(A.bill, { accountId: id });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toMatch(/credit limit of ₹1,000/);
    expect((await q(`select status from bills where id = '${A.bill}'`))[0]).toMatchObject({ status: 'open' });

    expect((await charge(A.bill, { accountId: id, overrideLimit: true })).status).toBe(403); // front desk cannot approve
    loginAs('managerA');
    const ok = await charge(A.bill, { accountId: id, overrideLimit: true });
    expect(ok.status).toBe(200);
    expect(ok.json.balance).toBe(1180);
  });
});

/* ───────── receiving payments ───────── */
describe('receiving payments on an account', () => {
  it('records part and full payments, and never accepts more than is owed', async () => {
    const id = await newAccount();
    await charge(A.bill, { accountId: id });

    expect((await entry(id, { type: 'payment', amount: 400, method: 'upi', reference: 'UTR123' })).status).toBe(201);
    expect((await detail(id)).json.balance).toBe(780);

    const over = await entry(id, { type: 'payment', amount: 800, method: 'cash' });
    expect(over.status).toBe(409);
    expect(over.json.error).toMatch(/Only ₹780 is due/);

    expect((await entry(id, { type: 'payment', amount: 780, method: 'cash' })).status).toBe(201);
    const settled = (await detail(id)).json;
    expect(settled.balance).toBe(0);
    expect(settled.entries.map((e: { kind: string; amount: number }) => `${e.kind}:${e.amount}`).sort()).toEqual(['charge:1180', 'payment:-400', 'payment:-780']);

    const none = await entry(id, { type: 'payment', amount: 1, method: 'cash' });
    expect(none.json.error).toMatch(/Nothing is due/);
  });

  it('rejects bad amounts and methods', async () => {
    const id = await newAccount();
    await charge(A.bill, { accountId: id });
    expect((await entry(id, { type: 'payment', amount: 0, method: 'cash' })).status).toBe(400);
    expect((await entry(id, { type: 'payment', amount: 10.005, method: 'cash' })).status).toBe(400);
    expect((await entry(id, { type: 'payment', amount: 10, method: 'razorpay' })).status).toBe(400);
  });

  it('adjustments are for managers and need a reason; entries cannot be edited or deleted by the database', async () => {
    const id = await newAccount();
    await charge(A.bill, { accountId: id });

    expect((await entry(id, { type: 'adjustment', amount: -100, note: 'discount' })).status).toBe(403); // front desk
    loginAs('managerA');
    expect((await entry(id, { type: 'adjustment', amount: -100 })).status).toBe(400);
    expect((await entry(id, { type: 'adjustment', amount: 0, note: 'nothing' })).status).toBe(400);
    expect((await entry(id, { type: 'adjustment', amount: -180, note: 'Written off, regular customer' })).status).toBe(201);
    expect((await detail(id)).json.balance).toBe(1000);

    // the shape rules live in the database too
    await expect(q(`insert into ledger_entries (tenant_id, account_id, kind, amount, method) values ('${A.tenant}', '${id}', 'payment', 50, 'cash')`)).rejects.toThrow();
    await expect(q(`insert into ledger_entries (tenant_id, account_id, kind, amount) values ('${A.tenant}', '${id}', 'charge', 50)`)).rejects.toThrow();
  });

  it('managers edit details and the limit; a clash on phone number is a clear refusal', async () => {
    const id = await newAccount();
    loginAs('frontA');
    expect((await call(accountApi.PATCH, 'PATCH', `/api/ledger/accounts/${id}`, { params: { id }, body: { creditLimit: 99 } })).status).toBe(403);
    loginAs('managerA');
    await create({ name: 'Asha', phone: '9000000002' });
    const clash = await call(accountApi.PATCH, 'PATCH', `/api/ledger/accounts/${id}`, { params: { id }, body: { phone: '9000000002' } });
    expect(clash.status).toBe(409);
    const ok = await call(accountApi.PATCH, 'PATCH', `/api/ledger/accounts/${id}`, { params: { id }, body: { creditLimit: 2500, name: 'Ravi K' } });
    expect(ok.status).toBe(200);
    expect((await detail(id)).json.account).toMatchObject({ name: 'Ravi K', creditLimit: 2500 });
  });
});

describe('what dues received do to the money reports', () => {
  it('counts payments on accounts as collected, and the balance as still owed, not the bill twice', async () => {
    const id = await newAccount();
    await charge(A.bill, { accountId: id });
    await entry(id, { type: 'payment', amount: 300, method: 'upi' });

    loginAs('ownerA');
    const f = (await call(finance.GET, 'GET', '/api/finance?range=all')).json;
    expect(f.summary.duesReceived).toBe(300);
    expect(f.summary.totalCollected).toBe(300);
    expect(f.summary.accountDues).toBe(880);
    expect(f.summary.outstanding).toBe(880); // the on-account bill is not also counted as unpaid
    expect(f.byMethod).toContainEqual({ method: 'upi', amount: 300, count: 1 });
  });
});

/* ───────── the Kitchen Display switch ───────── */
describe('switching the Kitchen Display off', () => {
  const put = (kdsEnabled: boolean) => call(kitchenApi.PUT, 'PUT', '/api/settings/kitchen', { body: { kdsEnabled } });

  it('is on by default, and only owners and managers change it', async () => {
    loginAs('waiterA');
    expect((await call(kitchenApi.GET, 'GET', '/api/settings/kitchen')).json).toEqual({ kdsEnabled: true });
    expect((await put(false)).status).toBe(403);
    loginAs('frontA');
    expect((await put(false)).status).toBe(403);
    loginAs('managerA');
    expect((await put(false)).status).toBe(200);
    expect((await call(kitchenApi.GET, 'GET', '/api/settings/kitchen')).json).toEqual({ kdsEnabled: false });
  });

  it('is per business, shows in tenant info, and blocks the kitchen screen\'s data', async () => {
    loginAs('kitchenA');
    expect((await call(kdsApi.GET, 'GET', `/api/kds/${A.outlet}`, { params: { outletId: A.outlet } })).status).toBe(200);

    loginAs('ownerA');
    await put(false);

    expect((await call(tenantInfo.GET, 'GET', '/api/tenant/info')).json.kdsEnabled).toBe(false);
    loginAs('kitchenA');
    const blocked = await call(kdsApi.GET, 'GET', `/api/kds/${A.outlet}`, { params: { outletId: A.outlet } });
    expect(blocked.status).toBe(409);
    expect(blocked.json.error).toMatch(/switched off/);

    loginAs('ownerB'); // the other business is untouched
    expect((await call(tenantInfo.GET, 'GET', '/api/tenant/info')).json.kdsEnabled).toBe(true);
    expect((await call(kdsApi.GET, 'GET', `/api/kds/${B.outlet}`, { params: { outletId: B.outlet } })).status).toBe(200);

    loginAs('ownerA');
    await put(true);
    loginAs('kitchenA');
    expect((await call(kdsApi.GET, 'GET', `/api/kds/${A.outlet}`, { params: { outletId: A.outlet } })).status).toBe(200);
  });

  it('hides the Kitchen Display from the menu and keeps people off its page', () => {
    const names = (features: { kds?: boolean }) => visibleNav('both', 'waiter', 'both', features).map((i) => i.name);
    expect(names({})).toEqual(['Orders', 'Kitchen Display']);
    expect(names({ kds: true })).toEqual(['Orders', 'Kitchen Display']);
    expect(names({ kds: false })).toEqual(['Orders']);
    expect(canOpen('/dashboard/kds', 'both', 'waiter', 'both', { kds: false })).toBe(false);
    expect(canOpen('/dashboard/kds/abc', 'both', 'owner', 'both', { kds: false })).toBe(false);
    expect(canOpen('/dashboard/orders', 'both', 'waiter', 'both', { kds: false })).toBe(true);
    expect(landingFor('both', 'kitchen', 'both', { kds: false })).toBe('/dashboard');
  });

  it('lets a waiter serve an order straight away only when there is no kitchen screen', () => {
    for (const status of ['new', 'acknowledged', 'preparing']) {
      expect(canMarkServed(status, true)).toBe(false);
      expect(canMarkServed(status, false)).toBe(true);
    }
    expect(canMarkServed('ready', true)).toBe(true);
    expect(canMarkServed('ready', false)).toBe(true);
    expect(canMarkServed('served', false)).toBe(false);
    expect(canMarkServed('closed', false)).toBe(false);
    expect(canMarkServed('cancelled', false)).toBe(false);
  });
});

describe('who sees the Ledger page', () => {
  it('the people who take payments do; waiters and kitchen do not', () => {
    const sees = (role: Parameters<typeof visibleNav>[1]) => visibleNav('both', role).some((i) => i.href === '/dashboard/ledger');
    for (const role of ['owner', 'manager', 'front_desk', 'cashier'] as const) expect(sees(role)).toBe(true);
    for (const role of ['waiter', 'kitchen'] as const) expect(sees(role)).toBe(false);
    expect(canOpen('/dashboard/ledger/some-id', 'both', 'waiter')).toBe(false);
    expect(canOpen('/dashboard/ledger', 'restaurant', 'cashier')).toBe(true);
    expect(canOpen('/dashboard/ledger', 'hotel', 'owner')).toBe(false); // it works on restaurant bills
  });
});

/* ───────── the whole bill behind a ledger charge ───────── */
describe('the ledger shows what was ordered, not just the total', () => {
  it('returns the items, subtotal, GST at the rate charged, and total for each charge', async () => {
    const id = await newAccount();
    const receipt = { subtotal: 1000, cgst: 90, sgst: 90, total: 1180, items: [{ name: 'Masala dosa', qty: 2, rate: 120, amt: 240 }, { name: 'Thali', qty: 3, rate: 253.33, amt: 760 }] };
    await q(`update bills set items_breakdown = '${JSON.stringify(receipt)}'::jsonb where id = '${A.bill}'`);
    await charge(A.bill, { accountId: id });

    const e = (await detail(id)).json.entries[0];
    expect(e.kind).toBe('charge');
    expect(e.bill).toMatchObject({ subtotal: 1000, cgst: 90, sgst: 90, gstRate: 18, total: 1180, paidEarlier: 0 });
    expect(e.bill.items.map((i: { name: string; qty: number }) => `${i.qty} ${i.name}`)).toEqual(['2 Masala dosa', '3 Thali']);
  });

  it('a payment has no bill, and a bill with no itemised lines still loads', async () => {
    const id = await newAccount();
    await charge(A.bill, { accountId: id });
    await entry(id, { type: 'payment', amount: 100, method: 'cash' });
    const entries = (await detail(id)).json.entries;
    expect(entries.find((x: { kind: string }) => x.kind === 'payment').bill).toBeNull();
    expect(entries.find((x: { kind: string }) => x.kind === 'charge').bill.items).toEqual([]);
  });
});

/* ───────── food GST comes from Settings ───────── */
describe('food GST on a settled table', () => {
  const settle = () => call(settleTab.POST, 'POST', '/api/orders/settle-tab', { body: { tableId: A.table } });
  const setRate = (foodGstPercent: number) => call(taxApi.PUT, 'PUT', '/api/settings/tax', { body: { foodGstPercent } });
  const billOf = async () => (await q<{ total_amount: string; items_breakdown: { cgst: number; sgst: number; gstRate: number; total: number } }>(`select total_amount, items_breakdown from bills where tenant_id = '${A.tenant}' order by created_at desc limit 1`))[0];

  it('uses 5% until the owner changes it, then the rate in Settings, split equally', async () => {
    loginAs('ownerA');
    expect((await call(taxApi.GET, 'GET', '/api/settings/tax')).json.foodGstPercent).toBe(5);
    await q(`update bills set status = 'void' where id = '${A.bill}'`); // keep the seeded bill out of the way
    expect((await setRate(12)).status).toBe(200);
    expect((await settle()).status).toBe(200);
    const bill = await billOf();
    expect(bill.items_breakdown).toMatchObject({ cgst: 12, sgst: 12, gstRate: 12, total: 224 }); // two dishes at 100 each
    expect(Number(bill.total_amount)).toBe(224);
  });

  it('charges no GST at 0, and refuses a rate that is out of range', async () => {
    loginAs('ownerA');
    expect((await setRate(0)).status).toBe(200);
    expect((await settle()).status).toBe(200);
    const bill = await billOf();
    expect(bill.items_breakdown).toMatchObject({ cgst: 0, sgst: 0, gstRate: 0, total: 200 });

    expect((await setRate(40)).status).toBe(400);
    expect((await setRate(-1)).status).toBe(400);
  });

  it('is each business\'s own setting', async () => {
    loginAs('ownerA');
    await setRate(18);
    loginAs('ownerB');
    expect((await call(taxApi.GET, 'GET', '/api/settings/tax')).json.foodGstPercent).toBe(5);
  });
});

/* ───────── no email address as a name ───────── */
describe('people are shown by name or role, never by email', () => {
  it('turns an email into the role, and leaves real names alone', () => {
    expect(displayName('Asha Rao', 'cashier')).toBe('Asha Rao');
    expect(displayName('sa.education5211@gmail.com', 'owner')).toBe('Owner');
    expect(displayName('', 'cashier')).toBe('Cashier');
    expect(displayName(undefined, 'front_desk')).toBe('Front Desk');
    expect(displayName(null, null)).toBe('Staff');
    expect(actorLabel('someone@x.com')).toBe('Staff');
    expect(actorLabel('Cashier')).toBe('Cashier');
    expect(actorLabel(null)).toBeNull();
  });

  it('a person with no name on their profile is recorded as their role', async () => {
    const clerk = (globalThis as unknown as { __clerk: Record<string, unknown> }).__clerk;
    clerk.user_ownerA = { publicMetadata: { tenant_id: A.tenant }, firstName: '', lastName: '', emailAddresses: [{ emailAddress: 'owner@example.com' }] };
    loginAs('ownerA');
    expect((await call(tenantInfo.GET, 'GET', '/api/tenant/info')).json.userName).toBe('Owner');

    const id = await newAccount(); // as front desk, who has a name
    loginAs('ownerA');
    await charge(A.bill, { accountId: id });
    expect((await q<{ recorded_by: string }>(`select recorded_by from ledger_entries where kind = 'charge'`))[0].recorded_by).toBe('Owner');
    expect((await detail(id)).json.entries[0].recordedBy).toBe('Owner');
  });

  it('an email saved in an older record is not shown', async () => {
    const id = await newAccount();
    await charge(A.bill, { accountId: id });
    await q(`update ledger_entries set recorded_by = 'old.user@gmail.com'`);
    expect((await detail(id)).json.entries[0].recordedBy).toBe('Front A'); // found again from the saved user id, not an email

    await q(`insert into payments (tenant_id, bill_id, amount, method, received_by) values ('${A.tenant}', '${A.bill}', 10, 'cash', 'old.user@gmail.com')`);
    const bills = (await call(billing.GET, 'GET', '/api/billing?kind=restaurant')).json;
    expect(JSON.stringify(bills)).not.toContain('@');
  });
});

/* ───────── who did it, from the saved user id ───────── */
describe('an old record that saved an email is shown by role', () => {
  it('the owner is "Owner", a staff member is their name, and nobody is called Staff when we can tell', async () => {
    const id = await newAccount(); // front desk "Front A"
    await charge(A.bill, { accountId: id }); // by front desk
    loginAs('ownerA');
    await entry(id, { type: 'payment', amount: 50, method: 'cash' }); // by the owner

    await q(`update ledger_entries set recorded_by = 'someone@gmail.com'`); // as saved before emails were hidden
    const entries = (await detail(id)).json.entries;
    expect(entries.find((e: { kind: string }) => e.kind === 'payment').recordedBy).toBe('Owner');
    expect(entries.find((e: { kind: string }) => e.kind === 'charge').recordedBy).toBe('Front A');

    await q(`update ledger_entries set recorded_by_user_id = null`); // nothing left to look up
    expect((await detail(id)).json.entries[0].recordedBy).toBe('Staff');
  });
});

/* ───────── the public statement ───────── */
describe('the customer\'s public statement', () => {
  const open = (token: string) => call(publicStatement.GET, 'GET', `/api/public/ledger/${token}`, { params: { token } });
  const tokenOf = async (id: string) => (await detail(id)).json.shareToken as string;

  async function seeded() {
    const id = await newAccount();
    const receipt = { subtotal: 1000, cgst: 90, sgst: 90, total: 1180, items: [{ name: 'Masala dosa', qty: 2, rate: 120, amt: 240 }] };
    await q(`update bills set items_breakdown = '${JSON.stringify(receipt)}'::jsonb where id = '${A.bill}'`);
    await charge(A.bill, { accountId: id });
    await entry(id, { type: 'payment', amount: 400, method: 'upi', reference: 'UTR-SECRET', note: 'internal note' });
    loginAs('managerA');
    await entry(id, { type: 'adjustment', amount: -80, note: 'Written off, internal reason' });
    return id;
  }

  it('makes one private link per customer, the same every time', async () => {
    const id = await newAccount();
    const t1 = await tokenOf(id);
    expect(t1).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(await tokenOf(id)).toBe(t1);
    const other = (await create({ name: 'Asha', phone: '9000000002' })).json.account.id;
    expect(await tokenOf(other)).not.toBe(t1);
  });

  it('opens without signing in and shows the bill, payments and a running balance', async () => {
    const id = await seeded();
    const token = await tokenOf(id);
    loginAs(null);

    const r = await open(token);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ businessName: 'Tenant A', balance: 700, totalBilled: 1180, totalPaid: 400 });
    expect(r.json.customer).toEqual({ name: 'Ravi Kumar', code: 1001, phone: 'XXXXXX3210' });
    expect(r.json.entries.map((e: { kind: string; amount: number; balanceAfter: number }) => [e.kind, e.amount, e.balanceAfter]))
      .toEqual([['charge', 1180, 1180], ['payment', -400, 780], ['adjustment', -80, 700]]);
    expect(r.json.entries[0].bill).toMatchObject({ gstRate: 18, items: [{ name: 'Masala dosa', qty: 2 }] });
    expect(r.res.headers.get('cache-control')).toBe('no-store');
  });

  it('never exposes staff names, notes, references, phone numbers or internal ids', async () => {
    const id = await seeded();
    const token = await tokenOf(id);
    loginAs(null);
    const text = JSON.stringify((await open(token)).json);
    for (const secret of ['UTR-SECRET', 'internal note', 'internal reason', 'Front A', 'Manager A', '9876543210', id, A.tenant, A.bill]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/@/);
  });

  it('refuses a made-up or malformed token, and stops working once reset or the business is suspended', async () => {
    const id = await seeded();
    const token = await tokenOf(id);
    loginAs(null);
    expect((await open('x'.repeat(24))).status).toBe(404);
    expect((await open('short')).status).toBe(404);
    expect((await open("../../etc/passwd")).status).toBe(404);

    loginAs('frontA');
    expect((await call(shareApi.POST, 'POST', `/api/ledger/accounts/${id}/share`, { params: { id } })).status).toBe(403);
    loginAs('managerA');
    const reset = await call(shareApi.POST, 'POST', `/api/ledger/accounts/${id}/share`, { params: { id } });
    expect(reset.status).toBe(200);
    expect(reset.json.shareToken).not.toBe(token);
    loginAs(null);
    expect((await open(token)).status).toBe(404); // the old link is dead
    expect((await open(reset.json.shareToken)).status).toBe(200);

    await q(`update tenants set status = 'suspended' where id = '${A.tenant}'`);
    expect((await open(reset.json.shareToken)).status).toBe(404);
  });

  it('another business cannot reset or read this customer\'s link', async () => {
    const id = await newAccount();
    loginAs('ownerB');
    expect((await call(shareApi.POST, 'POST', `/api/ledger/accounts/${id}/share`, { params: { id } })).status).toBe(404);
    expect((await detail(id)).status).toBe(404);
  });

  it('the WhatsApp reminder carries the link', () => {
    const text = statementMessage({ businessName: 'Cafe', customerName: 'Ravi', balance: 700, entries: [], link: 'https://example.com/s/abc' });
    expect(text).toContain('https://example.com/s/abc');
    expect(statementMessage({ businessName: 'Cafe', customerName: 'Ravi', balance: 700, entries: [] })).not.toContain('http');
  });
});

/* ───────── the dashboard tells the truth about money ───────── */
describe('the dashboard\'s money figures and order labels', () => {
  const stats = async () => (await call(dashboardStats.GET, 'GET', '/api/dashboard/stats')).json;

  it('a sale put on a customer account is not "collected", and is reported as on account', async () => {
    const id = await newAccount();
    await q(`update orders set status = 'closed', bill_id = '${A.bill}' where id = '${A.order}'`);
    let s0 = await stats();
    expect(s0.todayRevenue).toBe(0);
    expect(s0.toCollect).toBe(1180); // sent to billing, still unpaid
    expect(s0.recentOrders[0]).toMatchObject({ status: 'closed', billStatus: 'open' }); // so it must not be labelled "Paid"

    await charge(A.bill, { accountId: id });
    s0 = await stats();
    expect(s0).toMatchObject({ todayRevenue: 0, weekRevenue: 0, onAccountToday: 1180, toCollect: 0 });
    expect(s0.recentOrders[0].billStatus).toBe('on_account');
  });

  it('counts cash taken at billing and dues received on an account, once each', async () => {
    const id = await newAccount();
    expect((await call(billing.PATCH, 'PATCH', '/api/billing', { body: { billId: A.bill, paymentMethod: 'cash', amount: 500 } })).status).toBe(200);
    expect(await stats()).toMatchObject({ todayRevenue: 500, toCollect: 680 });

    await charge(A.bill, { accountId: id }); // the remaining 680 goes on the account
    expect(await stats()).toMatchObject({ todayRevenue: 500, onAccountToday: 680, toCollect: 0 });

    await entry(id, { type: 'payment', amount: 200, method: 'upi' });
    expect(await stats()).toMatchObject({ todayRevenue: 700, weekRevenue: 700 });
  });

  it('only counts its own business', async () => {
    const id = await newAccount();
    await charge(A.bill, { accountId: id });
    await entry(id, { type: 'payment', amount: 100, method: 'cash' });
    loginAs('ownerB');
    expect(await stats()).toMatchObject({ todayRevenue: 0, onAccountToday: 0 });
  });

  it('a closed order reads "Billed", never "Paid"', async () => {
    const { orderStatus } = await import('@/lib/order-status');
    expect(orderStatus('closed').label).toBe('Billed');
  });
});

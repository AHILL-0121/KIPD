'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { format } from 'date-fns';
import { ArrowLeft, Copy, HandCoins, Link2Off, MessageCircle, Pencil, Printer, SlidersHorizontal } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Dialog } from '@/components/ui/dialog';
import { LoadingState } from '@/components/ui/loading-state';
import { ErrorState } from '@/components/ui/error-state';
import { toast } from '@/components/ui/toaster';
import { useQuery } from '@/hooks/use-query';
import { formatCurrency } from '@/lib/currency';
import { confirmDialog } from '@/components/ui/confirm';
import { LEDGER_METHODS, LEDGER_METHOD_LABEL, statementMessage, whatsappLink, type LedgerEntryKind, type LedgerMethod } from '@/lib/ledger';

interface Entry {
  id: string;
  kind: LedgerEntryKind;
  amount: number;
  billId: string | null;
  method: string | null;
  reference: string | null;
  note: string | null;
  recordedBy: string | null;
  createdAt: string;
  /** On a charge: what was ordered and how the total was made up. */
  bill: BillSummary | null;
}
interface BillSummary {
  id: string;
  billedAt: string;
  items: { name: string; qty: number; rate: number; amt: number }[];
  subtotal: number;
  cgst: number;
  sgst: number;
  gstRate: number;
  total: number;
  paidEarlier: number;
}
interface Detail {
  canManage: boolean;
  shareToken: string;
  publicBaseUrl: string | null;
  businessName: string;
  balance: number;
  daysOverdue: number;
  buckets: { current: number; days31to60: number; days61to90: number; over90: number };
  account: { id: string; code: number; name: string; phone: string; creditLimit: number | null; notes: string | null; isActive: boolean };
  entries: Entry[];
}

const KIND_LABEL: Record<LedgerEntryKind, string> = { charge: 'Bill', payment: 'Payment received', adjustment: 'Adjustment' };

type Dlg = null | 'pay' | 'adjust' | 'edit';

/** The items on a bill with its subtotal, GST at the rate it was charged, and total. */
function BillLines({ bill }: { bill: BillSummary }) {
  const gst = bill.cgst + bill.sgst;
  return (
    <div className="mt-2 rounded-lg bg-stone-50 px-3 py-2 text-xs text-ink-soft space-y-1">
      {bill.items.map((i, idx) => (
        <div key={idx} className="flex justify-between gap-3">
          <span><span className="font-semibold text-amber-deep mr-1.5">{i.qty}×</span>{i.name}<span className="text-ink-muted"> @ {formatCurrency(i.rate)}</span></span>
          <span className="shrink-0">{formatCurrency(i.amt)}</span>
        </div>
      ))}
      <div className="flex justify-between border-t border-stone-200 pt-1"><span>Subtotal</span><span>{formatCurrency(bill.subtotal)}</span></div>
      {gst > 0 && (
        <>
          <div className="flex justify-between"><span>CGST ({bill.gstRate / 2}%)</span><span>{formatCurrency(bill.cgst)}</span></div>
          <div className="flex justify-between"><span>SGST ({bill.gstRate / 2}%)</span><span>{formatCurrency(bill.sgst)}</span></div>
        </>
      )}
      <div className="flex justify-between font-semibold text-ink border-t border-stone-200 pt-1"><span>Bill total</span><span>{formatCurrency(bill.total)}</span></div>
      {bill.paidEarlier > 0 && <div className="flex justify-between text-sage"><span>Paid when billed</span><span>-{formatCurrency(bill.paidEarlier)}</span></div>}
    </div>
  );
}

export default function LedgerAccountPage() {
  const { id } = useParams<{ id: string }>();
  const { data, isLoading, error, refetch } = useQuery<Detail>(`/api/ledger/accounts/${id}`);
  const [dialog, setDialog] = useState<Dlg>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [pay, setPay] = useState({ amount: '', method: 'cash' as LedgerMethod, reference: '', note: '' });
  const [adjust, setAdjust] = useState({ direction: 'lower' as 'lower' | 'raise', amount: '', note: '' });
  const [edit, setEdit] = useState({ name: '', phone: '', creditLimit: '', notes: '' });

  if (isLoading && !data) return <LoadingState message="Loading customer account..." />;
  if (error && !data) return <ErrorState title="Could not load this customer" message={error} reset={refetch} />;
  if (!data) return null;

  const { account, balance, entries } = data;
  const limitLeft = account.creditLimit !== null ? account.creditLimit - Math.max(balance, 0) : null;

  const close = () => { if (!busy) setDialog(null); };
  const open = (d: Exclude<Dlg, null>) => {
    setDialogError('');
    if (d === 'pay') setPay({ amount: balance > 0 ? String(balance) : '', method: 'cash', reference: '', note: '' });
    if (d === 'adjust') setAdjust({ direction: 'lower', amount: '', note: '' });
    if (d === 'edit') setEdit({ name: account.name, phone: account.phone, creditLimit: account.creditLimit === null ? '' : String(account.creditLimit), notes: account.notes ?? '' });
    setDialog(d);
  };

  const send = async (url: string, method: 'POST' | 'PATCH', body: unknown, done: string) => {
    if (busy) return;
    setBusy(true);
    setDialogError('');
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDialogError(res.status < 500 && typeof out.error === 'string' ? out.error : 'Could not save. Nothing was changed, please try again.');
        return;
      }
      setDialog(null);
      toast('success', done);
      refetch();
    } catch {
      setDialogError('Could not reach the server. Nothing was changed, please try again.');
    } finally {
      setBusy(false);
    }
  };

  const receive = () => send(`/api/ledger/accounts/${account.id}/entries`, 'POST', {
    type: 'payment', amount: pay.amount, method: pay.method, reference: pay.reference || undefined, note: pay.note || undefined,
  }, 'Payment recorded');

  const adjustBalance = () => send(`/api/ledger/accounts/${account.id}/entries`, 'POST', {
    type: 'adjustment', amount: (adjust.direction === 'lower' ? -1 : 1) * Number(adjust.amount), note: adjust.note,
  }, 'Adjustment recorded');

  const saveEdit = () => send(`/api/ledger/accounts/${account.id}`, 'PATCH', {
    name: edit.name, phone: edit.phone, creditLimit: edit.creditLimit.trim() === '' ? null : edit.creditLimit, notes: edit.notes,
  }, 'Customer updated');

  const toggleActive = () => send(`/api/ledger/accounts/${account.id}`, 'PATCH', { isActive: !account.isActive }, account.isActive ? 'Account switched off' : 'Account switched on');

  // The customer's own page: a designed statement they can read and print, reached by a private link.
  const statementUrl = `${(data.publicBaseUrl ?? window.location.origin).replace(/\/$/, '')}/s/${data.shareToken}`;
  const reminderUrl = whatsappLink(account.phone, statementMessage({ businessName: data.businessName || 'us', customerName: account.name, balance, entries, link: statementUrl }));

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(statementUrl); toast('success', 'Link copied', 'Paste it into any chat to share the statement.'); }
    catch { toast('error', 'Could not copy', statementUrl); }
  };

  const resetLink = async () => {
    const ok = await confirmDialog({ title: 'Reset the statement link?', message: 'The link already sent to this customer will stop working. A new one is made the next time you send a reminder.', confirmLabel: 'Reset link', danger: true });
    if (!ok) return;
    const res = await fetch(`/api/ledger/accounts/${account.id}/share`, { method: 'POST' });
    if (!res.ok) { toast('error', 'Could not reset the link', 'Nothing was changed, please try again.'); return; }
    toast('success', 'Link reset');
    refetch();
  };
  const buckets = data.buckets;
  const bucketTotal = buckets.current + buckets.days31to60 + buckets.days61to90 + buckets.over90;
  const actionCls = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm font-medium text-ink-soft hover:bg-stone-100 hover:border-stone-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber';

  return (
    <div className="p-4 md:p-8 overflow-x-hidden">
      <div className="mx-auto max-w-4xl">
        <Link href="/dashboard/ledger" className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-deep hover:underline mb-3">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" /> All customers
        </Link>

        {/* Who, and the one main action */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-serif text-2xl md:text-3xl font-bold text-ink break-words">{account.name}</h1>
              {!account.isActive && <Badge variant="stone">Switched off</Badge>}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
              <span className="rounded-md bg-stone-100 px-2 py-0.5 font-mono text-xs font-semibold text-ink-soft">ID {account.code}</span>
              <span>{account.phone}</span>
              {account.notes && <span className="truncate max-w-xs">{account.notes}</span>}
            </div>
          </div>
          <Button onClick={() => open('pay')} disabled={balance <= 0}>
            <HandCoins className="w-4 h-4" aria-hidden="true" />
            Receive payment
          </Button>
        </div>

        {/* Statement actions, all one size */}
        <div className="mt-4 flex flex-wrap gap-2">
          <a href={reminderUrl} target="_blank" rel="noopener noreferrer" className={actionCls}>
            <MessageCircle className="w-4 h-4" aria-hidden="true" />
            {balance > 0 ? 'Send reminder' : 'Send statement'}
          </a>
          <a href={statementUrl} target="_blank" rel="noopener noreferrer" className={actionCls}>
            <Printer className="w-4 h-4" aria-hidden="true" />
            View / print statement
          </a>
          <button type="button" onClick={copyLink} className={actionCls}>
            <Copy className="w-4 h-4" aria-hidden="true" />
            Copy link
          </button>
          {data.canManage && (
            <>
              <button type="button" onClick={() => open('adjust')} className={actionCls}>
                <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                Adjust balance
              </button>
              <button type="button" onClick={() => open('edit')} className={actionCls}>
                <Pencil className="w-4 h-4" aria-hidden="true" />
                Edit
              </button>
            </>
          )}
        </div>

        {/* Summary: one card instead of four */}
        <Card hover={false} className="mt-5 !p-0 overflow-hidden">
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-stone-200">
            <div className="px-5 py-4">
              <div className="text-xs font-medium uppercase tracking-wide text-ink-muted">{balance > 0 ? 'Owes you' : balance < 0 ? 'In credit' : 'Nothing owed'}</div>
              <div className={`mt-1 text-2xl font-bold ${balance > 0 ? 'text-terra' : 'text-ink'}`}>{formatCurrency(Math.abs(balance))}</div>
            </div>
            <div className="px-5 py-4">
              <div className="text-xs font-medium uppercase tracking-wide text-ink-muted">Credit limit</div>
              <div className="mt-1 text-2xl font-bold text-ink">{account.creditLimit === null ? 'No limit' : formatCurrency(account.creditLimit)}</div>
              {limitLeft !== null && <div className="text-xs text-ink-muted">{limitLeft >= 0 ? `${formatCurrency(limitLeft)} left` : `${formatCurrency(-limitLeft)} over`}</div>}
            </div>
            <div className="px-5 py-4">
              <div className="text-xs font-medium uppercase tracking-wide text-ink-muted">Oldest unpaid bill</div>
              <div className="mt-1 text-2xl font-bold text-ink">{balance > 0 ? `${data.daysOverdue} ${data.daysOverdue === 1 ? 'day' : 'days'}` : '-'}</div>
            </div>
          </div>
          {balance > 0 && bucketTotal > 0 && (
            <div className="border-t border-stone-200 bg-stone-50/60 px-5 py-3">
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-stone-200" role="img" aria-label="How old the amount owed is">
                {([
                  [buckets.current, 'bg-sage'],
                  [buckets.days31to60, 'bg-amber'],
                  [buckets.days61to90, 'bg-terra/70'],
                  [buckets.over90, 'bg-terra'],
                ] as const).map(([v, c], i) => v > 0 && <div key={i} className={c} style={{ width: `${(v / bucketTotal) * 100}%` }} />)}
              </div>
              <dl className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 text-xs">
                {([
                  ['Up to 30 days', buckets.current],
                  ['31 to 60 days', buckets.days31to60],
                  ['61 to 90 days', buckets.days61to90],
                  ['Over 90 days', buckets.over90],
                ] as const).map(([label, value]) => (
                  <div key={label} className="flex items-baseline justify-between sm:block">
                    <dt className="text-ink-muted">{label}</dt>
                    <dd className={`font-semibold ${value > 0 && label !== 'Up to 30 days' ? 'text-terra' : 'text-ink'}`}>{formatCurrency(value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </Card>

        {/* History */}
        <h2 className="mt-8 mb-3 font-serif text-lg font-bold text-ink">History</h2>
        <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
          {entries.map((e) => (
            <li key={e.id} className="px-4 py-3 text-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium text-ink">
                    {KIND_LABEL[e.kind]}
                    {e.method ? ` · ${LEDGER_METHOD_LABEL[e.method as LedgerMethod] ?? e.method}` : ''}
                    {e.reference ? ` · ${e.reference}` : ''}
                  </div>
                  <div className="text-xs text-ink-muted">
                    {format(new Date(e.createdAt), 'd MMM yyyy, h:mm a')}{e.recordedBy ? ` · ${e.recordedBy}` : ''}{e.note ? ` · ${e.note}` : ''}
                  </div>
                </div>
                <div className={`font-semibold tabular-nums shrink-0 ${e.amount < 0 ? 'text-sage' : 'text-ink'}`}>
                  {e.amount < 0 ? '-' : '+'}{formatCurrency(Math.abs(e.amount))}
                </div>
              </div>
              {e.bill && e.bill.items.length > 0 && (
                <details className="mt-1.5 group">
                  <summary className="cursor-pointer text-xs font-medium text-amber-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber">View bill ({e.bill.items.length} {e.bill.items.length === 1 ? 'item' : 'items'})</summary>
                  <BillLines bill={e.bill} />
                </details>
              )}
            </li>
          ))}
          {entries.length === 0 && <li className="text-center p-8 text-ink-muted">Nothing yet. Bills charged to this customer appear here.</li>}
        </ul>

        {data.canManage && (
          <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-stone-200 pt-4 text-xs text-ink-muted">
            <button type="button" onClick={toggleActive} disabled={busy} className="font-medium hover:text-ink hover:underline disabled:opacity-50">
              {account.isActive ? 'Switch this account off' : 'Switch this account back on'}
            </button>
            <button type="button" onClick={resetLink} disabled={busy} className="inline-flex items-center gap-1 font-medium hover:text-terra hover:underline disabled:opacity-50">
              <Link2Off className="w-3.5 h-3.5" aria-hidden="true" />
              Reset statement link
            </button>
            <span className="basis-full">A switched-off account keeps its history and can still receive payments, but takes no new bills.</span>
          </div>
        )}
      </div>

      {/* Receive payment */}
      <Dialog open={dialog === 'pay'} onClose={close} labelledBy="ledger-pay-title" dismissible={!busy} className="p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
        <h2 id="ledger-pay-title" className="text-2xl font-bold text-ink">Receive payment</h2>
        <p className="text-ink-muted mt-2">{account.name} owes {formatCurrency(Math.max(balance, 0))}. A part payment is fine.</p>
        <div className="mt-5 space-y-4">
          <Input label="Amount received" inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
          <Select
            label="How they paid"
            value={pay.method}
            onChange={(e) => setPay({ ...pay, method: e.target.value as LedgerMethod })}
            options={LEDGER_METHODS.map((m) => ({ value: m, label: LEDGER_METHOD_LABEL[m] }))}
          />
          <Input label="Reference (optional)" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} maxLength={60} placeholder="UPI transaction ID, slip number" />
          <Input label="Note (optional)" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} maxLength={200} />
        </div>
        {dialogError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{dialogError}</p>}
        <div className="mt-6 space-y-3">
          <Button className="w-full" onClick={receive} isLoading={busy} disabled={!(Number(pay.amount) > 0)}>{busy ? 'Saving…' : 'Record payment'}</Button>
          <Button variant="ghost" className="w-full" onClick={close} disabled={busy}>Cancel</Button>
        </div>
      </Dialog>

      {/* Adjust balance */}
      <Dialog open={dialog === 'adjust'} onClose={close} labelledBy="ledger-adjust-title" dismissible={!busy} className="p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
        <h2 id="ledger-adjust-title" className="text-2xl font-bold text-ink">Adjust balance</h2>
        <p className="text-ink-muted mt-2">For a write-off or to correct a mistake. History is never edited: this adds a new line, and it needs a reason.</p>
        <div className="mt-5 space-y-4">
          <Select
            label="What to do"
            value={adjust.direction}
            onChange={(e) => setAdjust({ ...adjust, direction: e.target.value as 'lower' | 'raise' })}
            options={[{ value: 'lower', label: 'Lower what they owe (write-off, discount)' }, { value: 'raise', label: 'Raise what they owe (correction)' }]}
          />
          <Input label="Amount" inputMode="decimal" value={adjust.amount} onChange={(e) => setAdjust({ ...adjust, amount: e.target.value })} />
          <Input label="Reason" value={adjust.note} onChange={(e) => setAdjust({ ...adjust, note: e.target.value })} maxLength={200} />
        </div>
        {dialogError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{dialogError}</p>}
        <div className="mt-6 space-y-3">
          <Button className="w-full" onClick={adjustBalance} isLoading={busy} disabled={!(Number(adjust.amount) > 0) || adjust.note.trim().length < 3}>{busy ? 'Saving…' : 'Record adjustment'}</Button>
          <Button variant="ghost" className="w-full" onClick={close} disabled={busy}>Cancel</Button>
        </div>
      </Dialog>

      {/* Edit customer */}
      <Dialog open={dialog === 'edit'} onClose={close} labelledBy="ledger-edit-title" dismissible={!busy} className="p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
        <h2 id="ledger-edit-title" className="text-2xl font-bold text-ink">Edit customer</h2>
        <div className="mt-5 space-y-4">
          <Input label="Name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={100} />
          <Input label="Mobile number" inputMode="tel" value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
          <Input label="Credit limit (leave empty for no limit)" inputMode="decimal" value={edit.creditLimit} onChange={(e) => setEdit({ ...edit, creditLimit: e.target.value })} />
          <Input label="Note" value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} maxLength={500} />
        </div>
        {dialogError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{dialogError}</p>}
        <div className="mt-6 space-y-3">
          <Button className="w-full" onClick={saveEdit} isLoading={busy} disabled={!edit.name.trim() || !edit.phone.trim()}>{busy ? 'Saving…' : 'Save'}</Button>
          <Button variant="ghost" className="w-full" onClick={close} disabled={busy}>Cancel</Button>
        </div>
      </Dialog>
    </div>
  );
}

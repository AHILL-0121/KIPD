'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { format } from 'date-fns';
import { Printer, Smartphone } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { LEDGER_METHOD_LABEL, type LedgerMethod } from '@/lib/ledger';
import { buildUpiPaymentUrl } from '@/lib/upi-qr';

interface BillLines {
  items: { name: string; qty: number; rate: number; amt: number }[];
  subtotal: number;
  cgst: number;
  sgst: number;
  gstRate: number;
  total: number;
  paidEarlier: number;
}
interface Row {
  id: string;
  kind: 'charge' | 'payment' | 'adjustment';
  at: string;
  amount: number;
  balanceAfter: number;
  method: string | null;
  bill: BillLines | null;
}
interface Statement {
  businessName: string;
  customer: { name: string; code: number; phone: string };
  generatedAt: string;
  balance: number;
  totalBilled: number;
  totalPaid: number;
  entries: Row[];
  upi: { id: string; name: string } | null;
}

const money = (n: number) => formatCurrency(Math.abs(n));

/**
 * A customer's own account statement, opened from the link sent to them. It is laid out as a document: what the screen
 * shows is what prints, on A4, with the buttons left out. It opens to read; printing is a button, never automatic. Nothing here is a screenshot of the app.
 */
export default function PublicStatementPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<Statement | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');

  useEffect(() => {
    let active = true;
    fetch(`/api/public/ledger/${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (res.status === 404) { if (active) setState('missing'); return; }
        if (!res.ok) throw new Error(String(res.status));
        const body: Statement = await res.json();
        if (active) { setData(body); setState('ready'); }
      })
      .catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [token]);

  if (state === 'loading') return <p className="p-10 text-center text-ink-muted">Loading your statement…</p>;
  if (state === 'missing' || state === 'error' || !data) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6 bg-cream">
        <div className="max-w-sm text-center">
          <h1 className="font-serif text-2xl font-bold text-ink">{state === 'missing' ? 'This link is no longer valid' : 'Could not load the statement'}</h1>
          <p className="mt-2 text-ink-muted">
            {state === 'missing' ? 'Please ask the restaurant to send you a new link.' : 'Please check your connection and try again.'}
          </p>
        </div>
      </main>
    );
  }

  const owes = data.balance > 0;
  const upiUrl = owes && data.upi
    ? buildUpiPaymentUrl({ upiId: data.upi.id, payeeName: data.upi.name, amount: data.balance, tenantName: data.businessName })
    : null;
  const label = (e: Row) =>
    e.kind === 'charge' ? 'Bill' : e.kind === 'payment' ? `Payment received${e.method ? ` (${LEDGER_METHOD_LABEL[e.method as LedgerMethod] ?? e.method})` : ''}` : 'Adjustment';

  return (
    <main className="min-h-screen bg-stone-100 print:bg-white py-3 sm:py-6 px-3 print:p-0">
      <style dangerouslySetInnerHTML={{ __html: '@media print { @page { size: A4; margin: 14mm; } html, body { background: #fff !important; } .statement-row { break-inside: avoid; } }' }} />

      <div className="mx-auto max-w-3xl print:max-w-none">
        <div className="mb-3 grid grid-cols-1 sm:flex sm:flex-wrap sm:justify-end gap-2 print:hidden">
          {upiUrl && (
            <a href={upiUrl} className="inline-flex items-center justify-center gap-2 rounded-lg bg-amber px-4 py-3 sm:py-2.5 text-sm font-medium text-white hover:bg-amber-deep">
              <Smartphone className="w-4 h-4" aria-hidden="true" /> Pay {money(data.balance)} by UPI
            </a>
          )}
          <button type="button" onClick={() => window.print()} className="inline-flex items-center justify-center gap-2 rounded-lg border border-stone-300 bg-white px-4 py-3 sm:py-2.5 text-sm font-medium text-ink hover:bg-stone-50">
            <Printer className="w-4 h-4" aria-hidden="true" /> Print or save as PDF
          </button>
        </div>

        <article className="bg-white shadow-sm rounded-2xl print:shadow-none print:rounded-none overflow-hidden">
          <header className="px-4 sm:px-10 pt-6 sm:pt-8 pb-5 sm:pb-6 border-b-4 border-amber">
            <p className="text-xs font-semibold uppercase tracking-widest text-ink-muted">Account statement</p>
            <h1 className="mt-1 font-serif text-2xl sm:text-3xl font-bold text-ink break-words">{data.businessName}</h1>
          </header>

          <section className="px-4 sm:px-10 py-5 sm:py-6 grid grid-cols-1 sm:grid-cols-2 gap-5 sm:gap-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-ink-muted">Customer</p>
              <p className="mt-1 text-lg font-semibold text-ink">{data.customer.name}</p>
              <p className="text-sm text-ink-muted">Customer ID {data.customer.code} · {data.customer.phone}</p>
              <p className="mt-3 text-xs text-ink-muted">Statement date {format(new Date(data.generatedAt), 'd MMM yyyy')}</p>
            </div>
            <div className={`rounded-xl px-5 py-4 ${owes ? 'bg-amber-pale' : 'bg-sage-pale'}`}>
              <p className="text-xs font-semibold uppercase tracking-widest text-ink-muted">{owes ? 'Balance due' : data.balance < 0 ? 'In credit' : 'Balance'}</p>
              <p className={`mt-1 text-3xl sm:text-4xl font-bold ${owes ? 'text-ink' : 'text-sage'}`}>{money(data.balance)}</p>
              <p className="mt-1 text-sm text-ink-soft">
                {owes ? `Billed ${money(data.totalBilled)} · Paid ${money(data.totalPaid)}` : data.balance === 0 ? 'Everything is settled. Thank you!' : `Billed ${money(data.totalBilled)} · Paid ${money(data.totalPaid)}`}
              </p>
            </div>
          </section>

          <section className="px-4 sm:px-10 pb-8">
            <table className="hidden sm:table print:table w-full text-sm border-collapse">
              <thead>
                <tr className="border-b-2 border-ink text-left text-xs uppercase tracking-wide text-ink-muted">
                  <th className="py-2 pr-3 font-semibold">Date</th>
                  <th className="py-2 pr-3 font-semibold">Details</th>
                  <th className="py-2 pr-3 text-right font-semibold">Charged</th>
                  <th className="py-2 pr-3 text-right font-semibold">Paid</th>
                  <th className="py-2 text-right font-semibold">Balance</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((e) => (
                  <tr key={e.id} className="statement-row border-b border-stone-200 align-top">
                    <td className="py-3 pr-3 whitespace-nowrap text-ink-soft">{format(new Date(e.at), 'd MMM yyyy')}</td>
                    <td className="py-3 pr-3 text-ink">
                      <div className="font-medium">{label(e)}</div>
                      {e.bill && e.bill.items.length > 0 && (
                        <div className="mt-1 text-xs text-ink-soft space-y-0.5">
                          {e.bill.items.map((i, idx) => (
                            <div key={idx} className="flex justify-between gap-3">
                              <span>{i.qty} × {i.name}</span>
                              <span className="shrink-0">{formatCurrency(i.amt)}</span>
                            </div>
                          ))}
                          {e.bill.cgst + e.bill.sgst > 0 && (
                            <>
                              <div className="flex justify-between gap-3 border-t border-stone-200 pt-0.5"><span>Subtotal</span><span>{formatCurrency(e.bill.subtotal)}</span></div>
                              <div className="flex justify-between gap-3"><span>CGST ({e.bill.gstRate / 2}%)</span><span>{formatCurrency(e.bill.cgst)}</span></div>
                              <div className="flex justify-between gap-3"><span>SGST ({e.bill.gstRate / 2}%)</span><span>{formatCurrency(e.bill.sgst)}</span></div>
                            </>
                          )}
                          {e.bill.paidEarlier > 0 && <div className="flex justify-between gap-3"><span>Paid when billed</span><span>-{formatCurrency(e.bill.paidEarlier)}</span></div>}
                        </div>
                      )}
                    </td>
                    <td className="py-3 pr-3 text-right whitespace-nowrap text-ink">{e.amount > 0 ? formatCurrency(e.amount) : ''}</td>
                    <td className="py-3 pr-3 text-right whitespace-nowrap text-sage">{e.amount < 0 ? formatCurrency(-e.amount) : ''}</td>
                    <td className="py-3 text-right whitespace-nowrap font-medium text-ink">{formatCurrency(e.balanceAfter)}</td>
                  </tr>
                ))}
                {data.entries.length === 0 && (
                  <tr><td colSpan={5} className="py-8 text-center text-ink-muted">Nothing on this account yet.</td></tr>
                )}
              </tbody>
              {data.entries.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 border-ink">
                    <td colSpan={4} className="py-3 pr-3 text-right font-semibold text-ink">{owes ? 'Balance due' : 'Balance'}</td>
                    <td className="py-3 text-right text-lg font-bold text-ink whitespace-nowrap">{formatCurrency(data.balance)}</td>
                  </tr>
                </tfoot>
              )}
            </table>

            {/* Phone: the same rows as cards, so nothing is cut off. Print always uses the table above. */}
            <ul className="sm:hidden print:hidden divide-y divide-stone-200 border-t-2 border-ink">
              {data.entries.map((e) => (
                <li key={e.id} className="py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-ink">{label(e)}</div>
                      <div className="text-xs text-ink-muted">{format(new Date(e.at), 'd MMM yyyy')}</div>
                    </div>
                    <div className={`shrink-0 text-right font-bold ${e.amount < 0 ? 'text-sage' : 'text-ink'}`}>
                      {e.amount < 0 ? '-' : '+'}{formatCurrency(Math.abs(e.amount))}
                    </div>
                  </div>
                  {e.bill && e.bill.items.length > 0 && (
                    <div className="mt-2 rounded-lg bg-stone-50 px-3 py-2 text-xs text-ink-soft space-y-1">
                      {e.bill.items.map((i, idx) => (
                        <div key={idx} className="flex justify-between gap-3">
                          <span className="min-w-0 break-words">{i.qty} × {i.name}</span>
                          <span className="shrink-0">{formatCurrency(i.amt)}</span>
                        </div>
                      ))}
                      {e.bill.cgst + e.bill.sgst > 0 && (
                        <>
                          <div className="flex justify-between gap-3 border-t border-stone-200 pt-1"><span>Subtotal</span><span>{formatCurrency(e.bill.subtotal)}</span></div>
                          <div className="flex justify-between gap-3"><span>CGST ({e.bill.gstRate / 2}%)</span><span>{formatCurrency(e.bill.cgst)}</span></div>
                          <div className="flex justify-between gap-3"><span>SGST ({e.bill.gstRate / 2}%)</span><span>{formatCurrency(e.bill.sgst)}</span></div>
                        </>
                      )}
                      {e.bill.paidEarlier > 0 && <div className="flex justify-between gap-3"><span>Paid when billed</span><span>-{formatCurrency(e.bill.paidEarlier)}</span></div>}
                    </div>
                  )}
                  <div className="mt-1.5 text-right text-xs text-ink-muted">Balance after: <span className="font-medium text-ink">{formatCurrency(e.balanceAfter)}</span></div>
                </li>
              ))}
              {data.entries.length === 0 && <li className="py-8 text-center text-ink-muted">Nothing on this account yet.</li>}
              {data.entries.length > 0 && (
                <li className="flex items-baseline justify-between border-t-2 border-ink pt-3">
                  <span className="font-semibold text-ink">{owes ? 'Balance due' : 'Balance'}</span>
                  <span className="text-lg font-bold text-ink">{formatCurrency(data.balance)}</span>
                </li>
              )}
            </ul>
          </section>

          <footer className="px-4 sm:px-10 py-5 bg-stone-50 print:bg-white border-t border-stone-200 text-center text-xs text-ink-muted">
            Thank you for dining with {data.businessName}. Please contact us if anything here looks wrong.
          </footer>
        </article>
      </div>
    </main>
  );
}

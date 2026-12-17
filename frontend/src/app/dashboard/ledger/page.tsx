'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { BookUser, IndianRupee, Plus, Search, Users } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/dialog';
import { LoadingState } from '@/components/ui/loading-state';
import { ErrorState } from '@/components/ui/error-state';
import { toast } from '@/components/ui/toaster';
import { useQuery } from '@/hooks/use-query';
import { formatCurrency } from '@/lib/currency';

interface AccountRow {
  id: string;
  code: number;
  name: string;
  phone: string;
  creditLimit: number | null;
  isActive: boolean;
  balance: number;
  daysOverdue: number;
  lastActivityAt: string | null;
}
interface AccountsResponse { accounts: AccountRow[]; totalDue: number; accountsOwing: number; canManage: boolean }

/** Customers who are allowed to pay later: who owes what, and for how long. */
export default function LedgerPage() {
  const { data, isLoading, error, refetch } = useQuery<AccountsResponse>('/api/ledger/accounts');
  const [view, setView] = useState<'owing' | 'all'>('owing');
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', creditLimit: '', notes: '' });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    return (data?.accounts ?? [])
      .filter((a) => (view === 'owing' ? a.balance > 0 : true))
      .filter((a) => !q || a.name.toLowerCase().includes(q) || String(a.code) === q || (digits.length > 0 && a.phone.includes(digits)))
      .sort((a, b) => (view === 'owing' ? b.daysOverdue - a.daysOverdue || b.balance - a.balance : a.name.localeCompare(b.name)));
  }, [data, view, search]);

  const openNew = () => { setForm({ name: '', phone: '', creditLimit: '', notes: '' }); setFormError(''); setShowNew(true); };

  const create = async () => {
    if (saving) return;
    setSaving(true);
    setFormError('');
    try {
      const res = await fetch('/api/ledger/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: form.name, phone: form.phone, creditLimit: form.creditLimit.trim() === '' ? null : form.creditLimit, notes: form.notes }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(res.status < 500 && typeof body.error === 'string' ? body.error : 'Could not add this customer. Nothing was changed, please try again.');
        return;
      }
      setShowNew(false);
      toast('success', `Customer added: ID ${body.account.code}`, `${form.name} can be charged to their account by typing this ID at billing.`);
      refetch();
    } catch {
      setFormError('Could not reach the server. Nothing was changed, please try again.');
    } finally {
      setSaving(false);
    }
  };

  if (isLoading && !data) return <LoadingState message="Loading customer accounts..." />;
  if (error && !data) return <ErrorState title="Could not load the ledger" message={error} reset={refetch} />;

  return (
    <div className="p-4 md:p-8 overflow-x-hidden">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="section-title">Customer ledger</h1>
          <p className="section-sub">Regular customers who are allowed to pay later, and what each one owes</p>
        </div>
        <Button onClick={openNew}>
          <Plus className="w-4 h-4" aria-hidden="true" />
          New customer
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 md:gap-6 mb-8">
        <Card hover={false}>
          <div className="flex items-center justify-between">
            <div>
              <div className="text-3xl font-bold text-ink mb-1">{formatCurrency(data?.totalDue ?? 0)}</div>
              <div className="text-sm text-ink-muted">Total still to collect</div>
            </div>
            <IndianRupee className="w-8 h-8 text-stone-400" aria-hidden="true" />
          </div>
        </Card>
        <Card hover={false}>
          <div className="flex items-center justify-between">
            <div>
              <div className="text-3xl font-bold text-ink mb-1">{data?.accountsOwing ?? 0}</div>
              <div className="text-sm text-ink-muted">Customers who owe</div>
            </div>
            <Users className="w-8 h-8 text-stone-400" aria-hidden="true" />
          </div>
        </Card>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-4">
        <div className="inline-flex rounded-lg bg-stone-100 p-1" role="group" aria-label="Which customers to show">
          {([['owing', 'Owing'], ['all', 'All customers']] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => setView(key)}
              className={`px-5 py-1.5 rounded-md text-sm font-semibold transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber ${view === key ? 'bg-white shadow-sm text-ink' : 'text-stone-500 hover:text-ink'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative sm:ml-auto sm:w-72">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search customers by name, phone or ID"
            placeholder="Search name, phone or ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl border border-stone-300 bg-white text-sm text-ink"
          />
        </div>
      </div>

      <div className="space-y-3">
        {rows.map((a) => (
          <Link
            key={a.id}
            href={`/dashboard/ledger/${a.id}`}
            className="flex items-center justify-between gap-4 bg-white rounded-2xl p-4 sm:p-5 shadow-sm border border-stone-200 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-ink truncate">{a.name}</h3>
                {!a.isActive && <Badge variant="stone">Switched off</Badge>}
              </div>
              <p className="text-sm text-ink-muted">
                ID {a.code} · {a.phone}
                {a.creditLimit !== null ? ` · limit ${formatCurrency(a.creditLimit)}` : ''}
              </p>
            </div>
            <div className="text-right shrink-0">
              <div className={`font-bold text-lg ${a.balance > 0 ? 'text-ink' : 'text-ink-muted'}`}>{a.balance > 0 ? formatCurrency(a.balance) : 'Settled'}</div>
              {a.balance > 0 && (
                <Badge variant={a.daysOverdue > 60 ? 'terra' : a.daysOverdue > 30 ? 'amber' : 'stone'} className="mt-1">
                  {a.daysOverdue === 0 ? 'Today' : `${a.daysOverdue} ${a.daysOverdue === 1 ? 'day' : 'days'}`}
                </Badge>
              )}
            </div>
          </Link>
        ))}
        {rows.length === 0 && (
          <div className="text-center p-10 text-ink-muted border border-dashed border-stone-200 rounded-xl">
            <BookUser className="w-10 h-10 text-stone-300 mx-auto mb-3" aria-hidden="true" />
            {(data?.accounts.length ?? 0) === 0
              ? 'No customers yet. Add a regular customer here, or while charging a bill to an account.'
              : view === 'owing' && !search ? 'Nobody owes you anything right now.' : 'No customers match.'}
          </div>
        )}
      </div>

      <Dialog open={showNew} onClose={() => setShowNew(false)} labelledBy="new-customer-title" dismissible={!saving} className="p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
        <h2 id="new-customer-title" className="text-2xl font-bold text-ink">New customer</h2>
        <p className="text-ink-muted mt-2">A 4-digit customer ID is given automatically. Their mobile number identifies them, so each customer has one account.</p>
        <div className="mt-5 space-y-4">
          <Input label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={100} />
          <Input label="Mobile number" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="10-digit number" />
          <Input label="Credit limit (optional)" inputMode="decimal" value={form.creditLimit} onChange={(e) => setForm({ ...form, creditLimit: e.target.value })} placeholder="No limit" />
          <Input label="Note (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} placeholder="For example: pays on the 1st of every month" />
        </div>
        {formError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{formError}</p>}
        <div className="mt-6 space-y-3">
          <Button className="w-full" onClick={create} isLoading={saving} disabled={!form.name.trim() || !form.phone.trim()}>{saving ? 'Adding…' : 'Add customer'}</Button>
          <Button variant="ghost" className="w-full" onClick={() => setShowNew(false)} disabled={saving}>Cancel</Button>
        </div>
      </Dialog>
    </div>
  );
}

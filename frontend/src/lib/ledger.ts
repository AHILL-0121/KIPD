import { z } from 'zod';

/**
 * Customer ledger helpers that need no database, so screens and tests can share them.
 *
 * Money is handled in whole paise inside these functions. An entry's amount is signed from the customer's side:
 * charges are positive (they owe more), payments negative (they owe less).
 */

/** Ways staff can record money received against an account. Same words as Settings > Payments. */
export const LEDGER_METHODS = ['cash', 'upi', 'card', 'bank_transfer'] as const;
export type LedgerMethod = (typeof LEDGER_METHODS)[number];

export const LEDGER_METHOD_LABEL: Record<LedgerMethod, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card (machine)',
  bank_transfer: 'Bank transfer',
};

export type LedgerEntryKind = 'charge' | 'payment' | 'adjustment';

/** Digits only. A leading 91 or 0 on a 12 or 11 digit number is dropped, so 98765 43210 and +91 98765 43210 are one customer. */
export function normalizePhone(input: string): string {
  let digits = input.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

/** 10-digit Indian mobile numbers start with 6 to 9. */
export const phoneSchema = z.string().trim().transform(normalizePhone)
  .refine((d) => /^[6-9]\d{9}$/.test(d), 'Enter a 10-digit mobile number');

/** Rupees with at most two decimals. */
export const rupeesSchema = z.coerce.number().refine((n) => Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Use at most two decimal places');
export const positiveRupees = rupeesSchema.pipe(z.number().positive().max(10_000_000));

export const accountInputSchema = z.object({
  name: z.string().trim().min(1, 'Enter the customer\'s name').max(100),
  phone: phoneSchema,
  /** Empty or null means no limit. */
  creditLimit: z.union([positiveRupees, z.null(), z.literal('').transform(() => null)]).optional(),
  notes: z.string().trim().max(500).nullish(),
});

export const toPaise = (rupees: number | string) => Math.round(Number(rupees) * 100);
export const fromPaise = (paise: number) => paise / 100;

export interface AgingEntry {
  amount: number | string; // signed, in rupees
  createdAt: Date | string;
}

export interface Aging {
  /** What the customer owes now, in rupees. Negative means they have paid ahead. */
  balance: number;
  /** When the oldest unpaid charge was made, or null when nothing is owed. */
  oldestDueAt: Date | null;
  /** Whole days since oldestDueAt (0 when nothing is owed). */
  daysOverdue: number;
  /** What is owed, split by how old the unpaid charges are. They add up to max(balance, 0). */
  buckets: { current: number; days31to60: number; days61to90: number; over90: number };
}

/**
 * Oldest charges are treated as paid first (a payment settles the oldest dues). What is left over, grouped by age,
 * is what the customer still owes. Entries are read in time order whatever order they are passed in.
 */
export function ageEntries(entries: AgingEntry[], now: Date = new Date()): Aging {
  const sorted = entries
    .map((e) => ({ paise: toPaise(e.amount), at: new Date(e.createdAt) }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());

  const open: { paise: number; at: Date }[] = [];
  let credit = 0; // money received ahead of any charge
  let balance = 0;
  for (const e of sorted) {
    balance += e.paise;
    if (e.paise > 0) {
      let amount = e.paise;
      if (credit > 0) { const used = Math.min(credit, amount); credit -= used; amount -= used; }
      if (amount > 0) open.push({ paise: amount, at: e.at });
    } else {
      let pay = -e.paise;
      while (pay > 0 && open.length > 0) {
        const used = Math.min(pay, open[0].paise);
        open[0].paise -= used;
        pay -= used;
        if (open[0].paise === 0) open.shift();
      }
      credit += pay;
    }
  }

  const buckets = { current: 0, days31to60: 0, days61to90: 0, over90: 0 };
  for (const o of open) {
    const days = Math.floor((now.getTime() - o.at.getTime()) / 86_400_000);
    if (days <= 30) buckets.current += o.paise;
    else if (days <= 60) buckets.days31to60 += o.paise;
    else if (days <= 90) buckets.days61to90 += o.paise;
    else buckets.over90 += o.paise;
  }
  const oldest = open[0]?.at ?? null;
  return {
    balance: fromPaise(balance),
    oldestDueAt: oldest,
    daysOverdue: oldest ? Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / 86_400_000)) : 0,
    buckets: {
      current: fromPaise(buckets.current),
      days31to60: fromPaise(buckets.days31to60),
      days61to90: fromPaise(buckets.days61to90),
      over90: fromPaise(buckets.over90),
    },
  };
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const dayMonth = (d: Date | string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

export interface StatementEntry { kind: LedgerEntryKind; amount: number; createdAt: Date | string; note?: string | null }

/** The text sent to a customer: what they owe and the last few movements on their account. */
export function statementMessage(opts: { businessName: string; customerName: string; balance: number; entries: StatementEntry[]; recent?: number; link?: string }): string {
  const lines = [`Hello ${opts.customerName},`];
  if (opts.balance > 0) lines.push(`Your outstanding balance at ${opts.businessName} is ${inr(opts.balance)}.`);
  else if (opts.balance < 0) lines.push(`Your account at ${opts.businessName} is ${inr(-opts.balance)} in credit.`);
  else lines.push(`Your account at ${opts.businessName} is fully settled. Thank you!`);

  const recent = [...opts.entries]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, opts.recent ?? 5)
    .reverse();
  if (recent.length) {
    lines.push('', 'Recent activity:');
    for (const e of recent) {
      const label = e.kind === 'charge' ? 'Bill' : e.kind === 'payment' ? 'Payment received' : 'Adjustment';
      lines.push(`${dayMonth(e.createdAt)}  ${label}  ${e.amount > 0 ? '+' : '-'}${inr(Math.abs(e.amount))}`);
    }
  }
  if (opts.link) lines.push('', `Your full statement, with every bill and payment: ${opts.link}`);
  if (opts.balance > 0) lines.push('', 'Kindly settle the balance at your earliest convenience. Thank you!');
  return lines.join('\n');
}

/** A wa.me link that opens WhatsApp with the message ready to send. India's country code is added. */
export function whatsappLink(phone: string, message: string): string {
  return `https://wa.me/91${normalizePhone(phone)}?text=${encodeURIComponent(message)}`;
}

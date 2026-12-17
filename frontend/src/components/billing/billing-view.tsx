'use client';

import { useState, useEffect, useRef } from 'react';
import { useLive } from '@/lib/use-live';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import Link from 'next/link';
import { Receipt, IndianRupee, CheckCircle2, Printer, Link2, Copy, FileText, BedDouble, X, QrCode, Mail, Split, Smartphone, BookUser } from 'lucide-react';
import { format } from 'date-fns';
import QRCode from 'qrcode';
import { formatCurrency } from '@/lib/currency';
import { billStatus } from '@/lib/bill-status';
import { suggestedDeposit } from '@/lib/deposit';
import { GST_STATES, splitGst } from '@/lib/gst';
import { buildUpiNote, buildUpiPaymentUrl } from '@/lib/upi-qr';
import { useAppMessages } from '@/components/ui/i18n-provider';

type BillKind = 'stay' | 'restaurant';

interface Payment {
  id: string;
  amount: number;
  method: string;
  reference: string | null;
  receivedBy: string | null;
  note: string | null;
  createdAt: string;
}

interface Bill {
  id: string;
  kind: BillKind;
  guestName: string;
  totalAmount: number;
  paidAmount: number;
  status: 'open' | 'partial' | 'paid' | 'on_account';
  /** Set when the bill was put on a regular customer's account to be paid later. */
  account?: { id: string; name: string } | null;
  createdAt: string;
  settledAt?: string | null;
  receipt?: {
    subtotal: number;
    cgst: number;
    sgst: number;
    igst?: number;
    gstRate?: number;
    /** One entry per GST rate on the bill (a stay with food charged to the room has two). */
    taxSummary?: Array<{ rate: number; taxable: number; tax: number }>;
    total: number;
    items: Array<{ name: string; qty: number; rate: number; amt: number }>;
  } | null;
  /** Set once the stay's invoice has been issued. */
  invoiceNumber?: string | null;
  stay?: { roomNumber: string | null; checkIn: string; checkOut: string; nights: number; bookingStatus: string } | null;
  payments: Payment[];
}

const METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card (machine)' },
  { value: 'bank_transfer', label: 'Bank transfer' },
];
const ONLINE_QR = { value: 'razorpay_qr', label: 'Online payment QR (Razorpay)' };
const ONLINE = { value: 'razorpay', label: 'Online payment link (Razorpay)' };
// The server's answer when Razorpay has no UPI for this account. Matched by text, so keep it in step with QR_UNAVAILABLE_MESSAGE in lib/razorpay.ts.
const QR_UNAVAILABLE = 'UPI QR codes are not available';
const QR_FLAG = 'kipd.qrUnavailable';
const isOnline = (method: string) => method === 'razorpay' || method === 'razorpay_qr';
const METHOD_LABEL: Record<string, string> = { ...Object.fromEntries(METHODS.map(m => [m.value, m.label])), razorpay: 'Online payment', razorpay_qr: 'Online payment', stripe: 'Card (online)' };

/** What Settings > Payments allows. Until it loads, every manual way is offered and online payment is not. */
interface PaySettings {
  manualMethods: string[];
  onlinePayments: boolean;
  depositPercent: number;
  razorpayConfigured: boolean;
  directUpiQr?: boolean;
  upiId?: string;
  upiName?: string;
  tenantName?: string;
}
const DEFAULT_PAY: PaySettings = { manualMethods: METHODS.map(m => m.value), onlinePayments: false, depositPercent: 0, razorpayConfigured: false, directUpiQr: false, upiId: '', upiName: '' };
const REFERENCE_LABEL: Record<string, string> = { upi: 'UPI transaction ID', card: 'Last 4 digits or slip number', bank_transfer: 'Bank reference' };

/** Two decimals, no thousands separator: what goes in the amount box. */
const plain = (n: number) => (Math.round(n * 100) / 100).toString();

export function BillingView({ kind }: { kind: BillKind }) {
  const m = useAppMessages();
  const copy = kind === 'stay'
    ? { title: m.billing.hotelTitle, sub: m.billing.hotelSub, empty: m.billing.hotelEmpty, chooseHint: m.billing.hotelChooseHint }
    : { title: m.billing.restaurantTitle, sub: m.billing.restaurantSub, empty: m.billing.restaurantEmpty, chooseHint: m.billing.restaurantChooseHint };
  const billStatusLabels: Record<string, string> = {
    open: m.billing.openLabel,
    partial: m.billing.partPaid,
    paid: m.billing.paid,
  };
  const methodLabels: Record<string, string> = m.finance.methods;
  const [bills, setBills] = useState<Bill[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'open' | 'history'>('open');
  const detailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selectedId || typeof window === 'undefined') return;
    if (window.innerWidth < 1024) {
      detailRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  }, [selectedId]);

  // Custom Receipt Config Binding
  const [receiptConfig, setReceiptConfig] = useState({
    header: 'KIPD RESTAURANT',
    subtext: 'GST INVOICE • WALK-IN',
    footer: 'WE ARE HAPPY TO SERVE YOU'
  });

  const [channel, setChannel] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState('');

  // The payment dialog
  const [showPay, setShowPay] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState('');
  const [form, setForm] = useState({ amount: '', method: 'cash', reference: '', note: '' });
  const [paySettings, setPaySettings] = useState<PaySettings>(DEFAULT_PAY);
  const [link, setLink] = useState<{ url: string; amount: number } | null>(null);
  const [copied, setCopied] = useState(false);
  // Set once Razorpay refuses a QR for lack of UPI, so staff are not offered something that cannot work. Lasts for this tab.
  const [qrUnavailable, setQrUnavailable] = useState(false);
  // Direct Zero-Fee UPI QR Code
  const [showDirectUpiQr, setShowDirectUpiQr] = useState(false);
  const [directUpiQrData, setDirectUpiQrData] = useState<{
    imageUrl: string;
    upiUrl: string;
    amount: number;
    note: string;
    payeeName: string;
    upiId: string;
  } | null>(null);
  const [generatingUpiQr, setGeneratingUpiQr] = useState(false);

  const openDirectUpiQr = async (customAmount?: number) => {
    if (!selected) return;
    const amt = customAmount ?? (Number(form.amount) > 0 ? Number(form.amount) : owed);
    if (!(amt > 0)) return;

    setGeneratingUpiQr(true);
    try {
      const tenantName = paySettings.tenantName || receiptConfig.header || (kind === 'stay' ? 'Hotel' : 'Restaurant');
      const nowDate = new Date();
      const note = buildUpiNote(tenantName, nowDate);
      const upiUrl = buildUpiPaymentUrl({
        upiId: paySettings.upiId || '',
        payeeName: paySettings.upiName || tenantName,
        amount: amt,
        tenantName,
        date: nowDate,
      });

      const imageUrl = await QRCode.toDataURL(upiUrl, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 320,
      });

      setDirectUpiQrData({
        imageUrl,
        upiUrl,
        amount: amt,
        note,
        payeeName: paySettings.upiName || tenantName,
        upiId: paySettings.upiId || '',
      });
      setShowDirectUpiQr(true);
    } catch (err) {
      console.error('Failed to generate UPI QR', err);
    } finally {
      setGeneratingUpiQr(false);
    }
  };

  useEffect(() => { try { if (sessionStorage.getItem(QR_FLAG)) setQrUnavailable(true); } catch { /* storage blocked: the flag just resets */ } }, []);
  // A QR on screen, waiting for the guest to scan it. paidBefore is what the bill had received when it was made.
  const [qr, setQr] = useState<{ id: string; imageUrl: string; amount: number; expiresAt: number; paidBefore: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Charge a restaurant bill to a guest's room
  const [showRoom, setShowRoom] = useState(false);
  const [inHouse, setInHouse] = useState<Bill[] | null>(null);
  const [roomBillId, setRoomBillId] = useState('');
  const [posting, setPosting] = useState(false);
  const [roomError, setRoomError] = useState('');

  // Put a restaurant bill on a regular customer's account (pay later)
  interface LedgerOption { id: string; code: number; name: string; phone: string; balance: number; creditLimit: number | null; isActive: boolean }
  const [showAccount, setShowAccount] = useState(false);
  const [accounts, setAccounts] = useState<LedgerOption[] | null>(null);
  const [canOverride, setCanOverride] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: '', phone: '' });
  const [overrideLimit, setOverrideLimit] = useState(false);
  const [charging, setCharging] = useState(false);
  const [accountError, setAccountError] = useState('');

  // The invoice dialog (hotel stays): who the invoice is made out to
  const [showInvoice, setShowInvoice] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [invoiceError, setInvoiceError] = useState('');
  const [buyer, setBuyer] = useState({ name: '', gstin: '', stateCode: '', address: '' });

  // Email receipt dialog
  const [showEmailReceipt, setShowEmailReceipt] = useState(false);
  const [receiptEmail, setReceiptEmail] = useState('');
  const [sendingReceipt, setSendingReceipt] = useState(false);
  const [emailReceiptError, setEmailReceiptError] = useState('');

  // Split restaurant bill dialog
  const [showSplit, setShowSplit] = useState(false);
  const [splitParts, setSplitParts] = useState('2');
  const [splitting, setSplitting] = useState(false);
  const [splitError, setSplitError] = useState('');

  const sendReceiptEmail = async () => {
    if (!selected || sendingReceipt) return;
    if (!receiptEmail.trim() || !receiptEmail.includes('@')) {
      setEmailReceiptError('Enter a valid email address.');
      return;
    }
    setSendingReceipt(true);
    setEmailReceiptError('');
    try {
      const res = await fetch(`/api/billing/${selected.id}/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: receiptEmail.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEmailReceiptError(res.status < 500 && typeof data.error === 'string' ? data.error : 'Could not send receipt. Check SMTP settings.');
        return;
      }
      setShowEmailReceipt(false);
      setNotice(`Receipt emailed to ${data.sentTo || receiptEmail.trim()}.`);
    } catch {
      setEmailReceiptError('Could not reach the server. Please try again.');
    } finally {
      setSendingReceipt(false);
    }
  };

  useEffect(() => {
    fetchBills();

    fetch('/api/settings')
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (data?.receiptSettings) setReceiptConfig(data.receiptSettings); })
      .catch(() => { }); // keep the default receipt

    fetch('/api/settings/payments')
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (data && Array.isArray(data.manualMethods)) setPaySettings({ ...DEFAULT_PAY, ...data }); })
      .catch(() => { }); // keep the defaults: staff can still record every manual way
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const fetchBills = () => {
    fetch(`/api/billing?kind=${kind}`)
      .then(res => { if (!res.ok) throw new Error(`Bills failed: ${res.status}`); return res.json(); })
      .then(data => { setBills(Array.isArray(data) ? data : []); setLoadFailed(false); })
      .catch((err) => { console.error(err); setLoadFailed(true); }); // keep what is on screen, but say it may be out of date
  };

  useLive(fetchBills, channel);

  const selected = bills.find(b => b.id === selectedId) ?? null;
  const owed = selected ? Math.round((selected.totalAmount - selected.paidAmount) * 100) / 100 : 0;

  // The ways offered in the dialog: the manual ones Settings allows, plus an online link (hotel or restaurant) when it is on.
  const methodOptions = [
    ...METHODS.filter(m => paySettings.manualMethods.includes(m.value)),
    ...(paySettings.onlinePayments && paySettings.razorpayConfigured ? [...(qrUnavailable ? [] : [ONLINE_QR]), ONLINE] : []),
  ];

  // A first payment on a hotel stay starts at the suggested deposit, when the property has one. Anything else starts at what is owed.
  const depositFor = (b: Bill) => (kind === 'stay' && b.paidAmount === 0 ? suggestedDeposit(b.totalAmount, paySettings.depositPercent) : 0);

  const openPay = () => {
    if (!selected) return;
    const deposit = depositFor(selected);
    setForm({ amount: plain(deposit > 0 ? deposit : owed), method: methodOptions[0]?.value ?? 'cash', reference: '', note: '' });
    setPayError('');
    setLink(null);
    setCopied(false);
    setShowPay(true);
  };
  const openRoom = () => {
    setRoomError('');
    setRoomBillId('');
    setInHouse(null);
    setShowRoom(true);
    // Guests who are checked in and whose stay is not yet invoiced: an issued invoice can no longer take new charges.
    fetch('/api/billing?kind=stay')
      .then(res => { if (!res.ok) throw new Error(String(res.status)); return res.json(); })
      .then((rows: Bill[]) => {
        const open = rows.filter(b => b.stay?.bookingStatus === 'checked_in' && !b.invoiceNumber);
        setInHouse(open);
        if (open.length === 1) setRoomBillId(open[0].id);
      })
      .catch(() => { setInHouse([]); setRoomError('Could not load the guests who are staying. Close this and try again.'); });
  };

  const openAccount = () => {
    setAccountError('');
    setCodeInput('');
    setAddingCustomer(false);
    setNewCustomer({ name: '', phone: '' });
    setOverrideLimit(false);
    setAccounts(null);
    setShowAccount(true);
    fetch('/api/ledger/accounts')
      .then(res => { if (!res.ok) throw new Error(String(res.status)); return res.json(); })
      .then((data: { accounts: LedgerOption[]; canManage: boolean }) => { setAccounts(data.accounts.filter(a => a.isActive)); setCanOverride(Boolean(data.canManage)); })
      .catch(() => { setAccounts([]); setAccountError('Could not load your customers. You can still add a new one, or close this and try again.'); });
  };

  // Who the typed ID is, and (when it is not an ID) which customers the typed name or phone could mean.
  const typed = codeInput.trim();
  const matched = accounts?.find(a => String(a.code) === typed) ?? null;
  const suggestions = !matched && typed.length >= 2 && !/^\d{4}$/.test(typed)
    ? (accounts ?? []).filter(a => a.name.toLowerCase().includes(typed.toLowerCase()) || (/\d/.test(typed) && a.phone.includes(typed.replace(/\D/g, '')))).slice(0, 5)
    : [];

  const chargeToAccount = async () => {
    if (!selected || charging) return;
    if (!addingCustomer && !matched) return;
    setCharging(true);
    setAccountError('');
    try {
      let id = matched?.id ?? '';
      let code = matched?.code ?? 0;
      if (addingCustomer) {
        const created = await fetch('/api/ledger/accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: newCustomer.name, phone: newCustomer.phone }),
        });
        const made = await created.json().catch(() => ({}));
        if (!created.ok) {
          setAccountError(created.status < 500 && typeof made.error === 'string' ? made.error : 'Could not add this customer. Nothing was changed, please try again.');
          return;
        }
        id = made.account.id;
        code = made.account.code;
      }
      const res = await fetch(`/api/billing/${selected.id}/charge-to-account`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: id, ...(overrideLimit ? { overrideLimit: true } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A new customer was already added; keep them selected so a retry does not try to add them twice.
        if (addingCustomer) { setAccounts(prev => [...(prev ?? []), { id, code, name: newCustomer.name.trim(), phone: newCustomer.phone, balance: 0, creditLimit: null, isActive: true }]); setAddingCustomer(false); setCodeInput(String(code)); }
        setAccountError(res.status < 500 && typeof data.error === 'string' ? data.error : 'Could not put this bill on the account. Nothing was changed, please try again.');
        return;
      }
      setShowAccount(false);
      setSelectedId(null);
      setNotice(`${formatCurrency(data.charged)} put on ${data.accountName}'s account (ID ${code}). They now owe ${formatCurrency(data.balance)}.`);
      fetchBills();
    } catch {
      setAccountError('Could not reach the server. Nothing was changed, please try again.');
    } finally {
      setCharging(false);
    }
  };

  const postToRoom = async () => {
    if (!selected || !roomBillId || posting) return;
    setPosting(true);
    setRoomError('');
    try {
      const res = await fetch(`/api/billing/${selected.id}/post-to-room`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stayBillId: roomBillId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRoomError(res.status < 500 && typeof data.error === 'string' ? data.error : 'Could not charge this to the room. Nothing was changed, please try again.');
        return;
      }
      const room = inHouse?.find(b => b.id === roomBillId)?.stay?.roomNumber;
      setShowRoom(false);
      setSelectedId(null);
      setNotice(`${formatCurrency(data.posted)} charged to Room ${room ?? ''}. It will be on that guest's bill.`);
      fetchBills();
    } catch {
      setRoomError('Could not reach the server. Nothing was changed, please try again.');
    } finally {
      setPosting(false);
    }
  };

  const openInvoice = () => {
    if (!selected) return;
    setBuyer({ name: selected.guestName, gstin: '', stateCode: '', address: '' });
    setInvoiceError('');
    setShowInvoice(true);
  };

  const handleSplitBill = async () => {
    if (!selected || splitting) return;
    const parts = Number(splitParts);
    if (!Number.isInteger(parts) || parts < 2 || parts > 10) {
      setSplitError('Choose between 2 and 10 equal parts.');
      return;
    }
    setSplitting(true);
    setSplitError('');
    try {
      const res = await fetch(`/api/billing/${selected.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'equal', parts }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSplitError(typeof data.error === 'string' ? data.error : 'Could not split the bill.');
        return;
      }
      setShowSplit(false);
      setSelectedId(null);
      setNotice(`Bill split evenly into ${parts} separate bills.`);
      fetchBills();
    } catch {
      setSplitError('Could not reach the server. Please try again.');
    } finally {
      setSplitting(false);
    }
  };

  const issueInvoice = async () => {
    if (!selected || issuing) return;
    setIssuing(true);
    setInvoiceError('');
    try {
      const res = await fetch(`/api/billing/${selected.id}/invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: buyer.name.trim() || undefined, gstin: buyer.gstin.trim() || undefined, stateCode: buyer.stateCode || undefined, address: buyer.address.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setInvoiceError(res.status < 500 && typeof data.error === 'string' ? data.error : 'Could not issue the invoice. Nothing was changed, please try again.');
        return;
      }
      setShowInvoice(false);
      setNotice(`Invoice ${data.number} issued.`);
      fetchBills();
    } catch {
      setInvoiceError('Could not reach the server. Nothing was changed, please try again.');
    } finally {
      setIssuing(false);
    }
  };

  // While a QR is showing: tick the countdown, and re-read the bill every few seconds to see the payment arrive.
  useEffect(() => {
    if (!qr) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(fetchBills, 3000);
    return () => { clearInterval(tick); clearInterval(poll); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qr?.id]);

  const qrPaid = !!qr && !!selected && selected.paidAmount >= qr.paidBefore + qr.amount - 0.005;
  const qrExpired = !!qr && !qrPaid && now >= qr.expiresAt;
  const secondsLeft = qr ? Math.max(0, Math.ceil((qr.expiresAt - now) / 1000)) : 0;

  const closePay = () => {
    // Leaving an unpaid QR open would let a guest pay after staff took cash instead, so stop it (best effort).
    if (qr && !qrPaid) fetch(`/api/billing?qr=${encodeURIComponent(qr.id)}`, { method: 'DELETE' }).catch(() => { });
    setShowPay(false); setPayError(''); setLink(null); setQr(null);
  };

  const copyLink = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.url); setCopied(true); } catch { setCopied(false); }
  };

  const handleRecordPayment = async () => {
    if (!selected || paying) return;
    const amount = Number(form.amount);
    if (!(amount > 0)) { setPayError('Enter the amount received.'); return; }
    if (Math.round(amount * 100) > Math.round(owed * 100)) { setPayError(`Only ${formatCurrency(owed)} is still owed on this bill.`); return; }
    setPaying(true);
    setPayError('');
    try {
      const res = await fetch('/api/billing', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          billId: selected.id,
          paymentMethod: form.method,
          amount,
          reference: form.method === 'cash' || isOnline(form.method) ? undefined : form.reference.trim() || undefined,
          note: form.note.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (form.method === 'razorpay_qr' && typeof data.error === 'string' && data.error.startsWith(QR_UNAVAILABLE)) {
          setQrUnavailable(true);
          try { sessionStorage.setItem(QR_FLAG, '1'); } catch { /* ignore */ }
          setForm({ ...form, method: 'razorpay' }); // the payment link is the way that works
        }
        setPayError(res.status < 500 && typeof data.error === 'string' ? data.error : 'Could not record the payment. Nothing was changed, please try again.');
        return;
      }
      if (form.method === 'razorpay_qr') {
        const data = await res.json().catch(() => ({}));
        if (!data?.paymentQr?.imageUrl) { setPayError('Razorpay did not return a QR code. Nothing was changed, please try again.'); return; }
        setNow(Date.now());
        setQr({ id: data.paymentQr.id, imageUrl: data.paymentQr.imageUrl, amount: data.paymentQr.amount, expiresAt: new Date(data.paymentQr.expiresAt).getTime(), paidBefore: selected.paidAmount });
        return; // nothing is recorded until the guest pays; the bill updates by itself then
      }
      if (form.method === 'razorpay') {
        const data = await res.json().catch(() => ({}));
        if (!data?.paymentLink?.url) { setPayError('Razorpay did not return a payment link. Nothing was changed, please try again.'); return; }
        setLink({ url: data.paymentLink.url, amount: data.paymentLink.amount });
        return; // nothing is recorded until the guest pays; the bill updates by itself then
      }
      const left = Math.round((owed - amount) * 100) / 100;
      setNotice(left > 0
        ? `${formatCurrency(amount)} recorded for ${selected.guestName}. ${formatCurrency(left)} is still owed.`
        : `${selected.guestName}'s bill is paid in full.`);
      setTimeout(() => setNotice(''), 6000);
      closePay();
      fetchBills();
    } catch (err) {
      console.error(err);
      setPayError('Could not reach the server. Nothing was changed, please try again.');
    } finally {
      setPaying(false);
    }
  };

  const openBills = bills.filter(b => b.status === 'open' || b.status === 'partial');
  // Bills put on a customer's account are finished as far as billing goes: what is owed now lives in the ledger.
  const allPaidBills = bills.filter(b => b.status === 'paid' || b.status === 'on_account');
  const today = new Date().toDateString();
  // Money actually received today, part payments included.
  const collectedToday = bills.flatMap(b => b.payments).filter(p => new Date(p.createdAt).toDateString() === today).reduce((sum, p) => sum + p.amount, 0);
  const outstanding = openBills.reduce((sum, b) => sum + (b.totalAmount - b.paidAmount), 0);

  // The stay's dates read as "3 Nov – 5 Nov · 2 nights".
  const stayLine = (b: Bill) => b.stay
    ? `Room ${b.stay.roomNumber ?? '?'} · ${format(new Date(b.stay.checkIn), 'd MMM')} – ${format(new Date(b.stay.checkOut), 'd MMM')} · ${b.stay.nights} ${b.stay.nights === 1 ? 'night' : 'nights'}`
    : '';

  const receiptHeader = kind === 'stay' && /restaurant/i.test(receiptConfig.header) ? receiptConfig.header.replace(/restaurant/i, 'HOTEL') : receiptConfig.header;
  const receiptSub = selected?.stay ? `STAY · ${stayLine(selected)}`.toUpperCase() : receiptConfig.subtext;

  return (
    <div className="p-4 md:p-8 overflow-x-hidden">
      <style dangerouslySetInnerHTML={{
        __html: `
        @media print {
          @page {
            margin: 0;
            size: 80mm auto;
          }
          body * {
            visibility: hidden;
          }
          * {
            overflow: visible !important;
            height: auto !important;
            min-height: auto !important;
            position: static !important;
          }
          #thermal-receipt-container, #thermal-receipt-container * {
            visibility: visible;
          }
          #thermal-receipt-container {
            position: absolute !important;
            left: 0;
            top: 0;
            margin: 0;
            width: 80mm;
            padding: 0;
          }
          #thermal-receipt {
            width: 80mm;
            margin: 0;
            padding: 4mm;
            border: none !important;
            box-shadow: none !important;
          }
        }
      `}} />
      <div className="mb-6 print:hidden flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="section-title">{copy.title}</h1>
          <p className="section-sub">{copy.sub}</p>
        </div>
        <div className="flex bg-stone-200/50 rounded-lg p-1 w-fit border border-stone-200">
          <button
            aria-pressed={viewMode === 'open'}
            onClick={() => { setViewMode('open'); setSelectedId(null); }}
            className={`px-5 py-1.5 rounded-md text-sm font-semibold transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber ${viewMode === 'open' ? 'bg-white shadow-sm text-ink' : 'text-stone-500 hover:text-ink'}`}
          >
            {m.billing.toCollect}
          </button>
          <button
            aria-pressed={viewMode === 'history'}
            onClick={() => { setViewMode('history'); setSelectedId(null); }}
            className={`px-5 py-1.5 rounded-md text-sm font-semibold transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber ${viewMode === 'history' ? 'bg-white shadow-sm text-ink' : 'text-stone-500 hover:text-ink'}`}
          >
            {m.billing.paidInvoices}
          </button>
        </div>
      </div>

      {loadFailed && (
        <p role="status" className="mb-6 rounded-lg bg-amber-pale px-4 py-3 text-sm text-amber-deep print:hidden">
          Couldn&apos;t refresh just now. What you see may be a little out of date, and we&apos;ll keep trying.
        </p>
      )}
      {notice && (
        <p role="status" className="mb-6 rounded-lg bg-sage-pale px-4 py-3 text-sm text-sage font-medium print:hidden">{notice}</p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6 mb-8 print:hidden">
        {[
          { label: m.billing.stillToCollect, value: formatCurrency(outstanding), icon: IndianRupee },
          { label: m.billing.unpaidBills, value: String(openBills.length), icon: Receipt },
          { label: m.billing.collectedToday, value: formatCurrency(collectedToday), icon: CheckCircle2 },
        ].map(({ label, value, icon: Icon }) => (
          <Card key={label} hover={false}>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-3xl font-bold text-ink mb-1">{value}</div>
                <div className="text-sm text-ink-muted">{label}</div>
              </div>
              <Icon className="w-8 h-8 text-stone-400" aria-hidden="true" />
            </div>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 relative">
        {/* Left Column Feed */}
        <div className="print:hidden">

          {viewMode === 'open' && (
            <>
              <h2 className="font-serif text-xl font-bold mb-4">{m.billing.unpaidBills}</h2>
              <div className="space-y-3">
                {openBills.map((bill) => (
                  <button
                    key={bill.id}
                    type="button"
                    aria-pressed={selectedId === bill.id}
                    className={`block w-full text-left bg-white rounded-2xl p-4 sm:p-6 shadow-sm border border-stone-200 transition-all hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber ${selectedId === bill.id ? 'ring-2 ring-amber ring-offset-2' : ''}`}
                    onClick={() => setSelectedId(selectedId === bill.id ? null : bill.id)}
                  >
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <h3 className="font-semibold text-ink">{bill.guestName}</h3>
                        {bill.stay && <p className="text-sm text-ink-muted">{stayLine(bill)}</p>}
                      </div>
                      <Badge variant={billStatus(bill.status).tone}>{billStatusLabels[bill.status] ?? billStatus(bill.status).label}</Badge>
                    </div>

                    <div className="flex items-center justify-between pt-3 border-t border-stone-200">
                      <div className="text-sm text-ink-muted">
                        {bill.paidAmount > 0
                          ? `${formatCurrency(bill.paidAmount)} ${m.billing.paidLabel}, ${formatCurrency(bill.totalAmount - bill.paidAmount)} ${m.billing.owed}`
                          : bill.receipt ? `${bill.receipt.items.length} ${bill.receipt.items.length === 1 ? 'item' : 'items'}` : m.billing.openItemsHint}
                      </div>
                      <div className="font-bold text-lg text-ink">
                        {formatCurrency(bill.totalAmount)}
                      </div>
                    </div>
                  </button>
                ))}
                {openBills.length === 0 && (
                  <div className="text-center p-8 text-ink-muted border border-dashed border-stone-200 rounded-xl">{copy.empty}</div>
                )}
              </div>
            </>
          )}

          {viewMode === 'history' && (
            <>
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-serif text-xl font-bold text-ink">{m.billing.paidInvoices}</h2>
                <Badge variant="stone">{allPaidBills.length} {m.billing.inTotal}</Badge>
              </div>
              <div className="space-y-3">
                {allPaidBills.map((bill) => (
                  <button
                    key={bill.id}
                    type="button"
                    aria-pressed={selectedId === bill.id}
                    className={`block w-full text-left bg-white rounded-2xl p-4 sm:p-6 shadow-sm border border-stone-200 transition-all hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber ${selectedId === bill.id ? 'ring-2 ring-sage ring-offset-2' : ''}`}
                    onClick={() => setSelectedId(selectedId === bill.id ? null : bill.id)}
                  >
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <h3 className="font-semibold text-ink">{bill.guestName}</h3>
                        <p className="text-xs text-ink-muted font-mono mt-1">
                          {new Date(bill.createdAt).toLocaleDateString()} at {new Date(bill.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                      <div className="flex flex-col items-end">
                        <div className="font-bold text-lg text-ink">
                          {formatCurrency(bill.totalAmount)}
                        </div>
                        <Badge variant={billStatus(bill.status).tone} className="mt-1">{billStatusLabels[bill.status] ?? billStatus(bill.status).label}</Badge>
                      </div>
                    </div>
                  </button>
                ))}
                {allPaidBills.length === 0 && (
                  <div className="text-center p-8 text-ink-muted border border-dashed border-stone-200 rounded-xl">{m.billing.noPaidInvoices}</div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Right Column: the bill, its payments, and the receipt */}
        <div ref={detailRef}>
          {selected ? (
            <Card hover={false} className="lg:sticky lg:top-8">
              <div className="flex items-center justify-between mb-6 print:hidden">
                <div>
                  <h2 className="font-serif text-2xl font-bold text-ink">{selected.guestName}</h2>
                  {selected.stay && <p className="text-ink-muted">{stayLine(selected)}</p>}
                </div>
                <div className="flex items-center gap-3">
                  <Badge variant={billStatus(selected.status).tone}>{billStatusLabels[selected.status] ?? billStatus(selected.status).label}</Badge>
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    aria-label="Close bill"
                    className="p-2 rounded-full bg-stone-100 text-ink-soft hover:bg-stone-200 hover:text-ink transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {selected.receipt ? (
                <div id="thermal-receipt-container" className="mb-6 w-full max-w-[300px] mx-auto">
                  <div id="thermal-receipt" className="p-4 bg-white border border-stone-200 rounded-md font-mono text-xs w-full shadow-sm">
                    <div className="text-center mb-4 pb-4 border-b border-dashed border-stone-300">
                      <h3 className="font-bold text-lg leading-tight uppercase tracking-widest mb-1">{receiptHeader}</h3>
                      <p className="text-[10px] text-stone-500 uppercase leading-none">{receiptSub}</p>
                    </div>

                    <table className="w-full mb-4">
                      <thead>
                        <tr className="border-b border-dashed border-stone-300 uppercase">
                          <th className="text-left pb-1 font-semibold w-1/2">Item</th>
                          <th className="text-center pb-1 font-semibold">Qty</th>
                          <th className="text-right pb-1 font-semibold">Rate</th>
                          <th className="text-right pb-1 font-semibold">Amt</th>
                        </tr>
                      </thead>
                      <tbody className="align-top">
                        {selected.receipt.items.map((item, idx) => (
                          <tr key={idx} className="border-b border-stone-100/50">
                            <td className="py-2 pr-2">{item.name}</td>
                            <td className="py-2 text-center text-stone-600">{item.qty}</td>
                            <td className="py-2 text-right text-stone-600">{item.rate}</td>
                            <td className="py-2 text-right font-medium">{item.amt}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    {/* Tax lines only when the bill has tax (a stay bill has it when the hotel charges room GST in Settings) */}
                    {(selected.receipt.sgst > 0 || selected.receipt.cgst > 0) && (
                      <div className="space-y-1 mb-4 pt-2 border-t border-dashed border-stone-300 w-3/4 ml-auto">
                        <div className="flex justify-between text-[11px] text-stone-600">
                          <span>Sub Total:</span>
                          <span>Rs {selected.receipt.subtotal.toFixed(2)}</span>
                        </div>
                        {(selected.receipt.taxSummary?.filter(g => g.tax > 0) ?? [{ rate: selected.receipt.gstRate ?? (selected.receipt.subtotal > 0 ? Math.round(((selected.receipt.cgst + selected.receipt.sgst) / selected.receipt.subtotal) * 10000) / 100 : 0), tax: selected.receipt.cgst + selected.receipt.sgst }]).map(g => {
                          const half = splitGst(Math.round(g.tax * 100), false);
                          return (
                            <div key={g.rate} className="pb-1">
                              <div className="flex justify-between text-[11px] text-stone-600"><span>SGST ({g.rate / 2}%):</span><span>Rs {(half.sgstPaise / 100).toFixed(2)}</span></div>
                              <div className="flex justify-between text-[11px] text-stone-600"><span>CGST ({g.rate / 2}%):</span><span>Rs {(half.cgstPaise / 100).toFixed(2)}</span></div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex justify-between font-bold text-sm border-y border-dashed border-stone-300 py-2 mb-6 w-full">
                      <span>TOTAL</span>
                      <span>: Rs {selected.receipt.total.toFixed(2)}</span>
                    </div>

                    <div className="text-center">
                      <p className="text-[10px] text-stone-500 font-bold tracking-widest uppercase">{receiptConfig.footer}</p>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="space-y-2 mb-6 pt-4 border-t-2 border-stone-300 print:hidden">
                <div className="flex justify-between text-ink-muted">
                  <span>{m.billing.total}</span>
                  <span>{formatCurrency(selected.totalAmount)}</span>
                </div>
                <div className="flex justify-between text-ink-muted">
                  <span>{m.billing.paid}</span>
                  <span className="text-sage">-{formatCurrency(selected.paidAmount)}</span>
                </div>
                <div className="flex justify-between text-2xl font-bold text-ink">
                  <span>{m.billing.stillOwed}</span>
                  <span>{formatCurrency(owed)}</span>
                </div>
              </div>

              {selected.payments.length > 0 && (
                <div className="mb-6 print:hidden">
                  <h3 className="text-sm font-semibold text-ink mb-2">{m.settings.paymentsTitle}</h3>
                  <ul className="space-y-2">
                    {selected.payments.map(p => (
                      <li key={p.id} className="flex items-start justify-between gap-3 rounded-lg bg-stone-50 px-3 py-2 text-sm">
                        <div className="min-w-0">
                          <div className="font-medium text-ink">{methodLabels[p.method] ?? METHOD_LABEL[p.method] ?? p.method}{p.reference ? ` · ${p.reference}` : ''}</div>
                          <div className="text-xs text-ink-muted">
                            {format(new Date(p.createdAt), 'd MMM, h:mm a')}{p.receivedBy ? ` · received by ${p.receivedBy}` : ''}{p.note ? ` · ${p.note}` : ''}
                          </div>
                        </div>
                        <div className="font-semibold text-ink">{formatCurrency(p.amount)}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {selected.status === 'on_account' && (
                <p className="mb-4 rounded-lg bg-stone-100 px-4 py-3 text-sm text-ink print:hidden">
                  Put on {selected.account ? <Link href={`/dashboard/ledger/${selected.account.id}`} className="font-semibold text-amber-deep underline">{selected.account.name}&apos;s account</Link> : 'a customer account'} to be paid later. Payments are recorded there.
                </p>
              )}

              <div className="space-y-3 print:hidden">
                {selected.status !== 'paid' && selected.status !== 'on_account' && (
                  <>
                    <Button className="w-full" onClick={openPay}>
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      {m.billing.recordPayment}
                    </Button>
                    {paySettings.directUpiQr && paySettings.upiId && (
                      <Button
                        variant="ghost"
                        className="w-full border border-stone-200 text-ink hover:bg-stone-50 flex items-center justify-center gap-2"
                        onClick={() => openDirectUpiQr()}
                        isLoading={generatingUpiQr}
                      >
                        <QrCode className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                        {m.billing.showUpiQr}
                      </Button>
                    )}
                  </>
                )}

                {kind === 'restaurant' && (selected.status === 'open' || selected.status === 'partial') && (
                  <Button variant="ghost" className="w-full" onClick={openAccount}>
                    <BookUser className="w-4 h-4" aria-hidden="true" />
                    Charge to customer account
                  </Button>
                )}

                {kind === 'restaurant' && selected.status === 'open' && selected.payments.length === 0 && (
                  <>
                    <Button variant="ghost" className="w-full" onClick={openRoom}>
                      <BedDouble className="w-4 h-4" aria-hidden="true" />
                      {m.billing.chargeToRoom}
                    </Button>
                    <Button
                      variant="ghost"
                      className="w-full"
                      onClick={() => {
                        setSplitParts('2');
                        setSplitError('');
                        setShowSplit(true);
                      }}
                    >
                      <Split className="w-4 h-4" aria-hidden="true" />
                      {m.billing.splitBill}
                    </Button>
                  </>
                )}

                {kind === 'restaurant' && selected.status !== 'paid' && selected.status !== 'on_account' && (
                  <Link
                    href={`/pay/${selected.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-stone-200 px-4 py-2 text-base font-medium text-ink-soft hover:bg-stone-100 hover:border-stone-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
                  >
                    <Smartphone className="w-4 h-4" aria-hidden="true" />
                    {m.billing.openPayAtTable}
                  </Link>
                )}

                {selected.stay && (selected.invoiceNumber ? (
                  <Link
                    href={`/dashboard/billing/hotel/invoice/${selected.id}`}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-stone-200 px-4 py-2 text-base font-medium text-ink-soft hover:bg-stone-100 hover:border-stone-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
                  >
                    <FileText className="w-4 h-4" aria-hidden="true" />
                    Open invoice {selected.invoiceNumber}
                  </Link>
                ) : (
                  <Button variant="ghost" className="w-full" onClick={openInvoice}>
                    <FileText className="w-4 h-4" aria-hidden="true" />
                    {m.billing.issueInvoice}
                  </Button>
                ))}

                <Button variant="ghost" className="w-full" onClick={() => window.print()}>
                  <Printer className="w-4 h-4" aria-hidden="true" />
                  {m.billing.printBill}
                </Button>

                <Button
                  variant="ghost"
                  className="w-full"
                  onClick={() => {
                    setReceiptEmail('');
                    setEmailReceiptError('');
                    setShowEmailReceipt(true);
                  }}
                >
                  <Mail className="w-4 h-4" aria-hidden="true" />
                  {m.billing.emailReceipt}
                </Button>
              </div>
            </Card>
          ) : (
            <div className="flex items-center justify-center h-96 text-ink-muted">
              {copy.chooseHint}
            </div>
          )}
        </div>
      </div>

      <Dialog open={showPay && !!selected} onClose={closePay} labelledBy="pay-title" dismissible={!paying} className="p-8 max-w-md w-full">
        {selected && (
          <>
            <h2 id="pay-title" className="text-2xl font-bold text-ink">Record payment</h2>
            <p className="text-ink-muted mt-2">
              {selected.guestName}: total {formatCurrency(selected.totalAmount)}, paid {formatCurrency(selected.paidAmount)}, <span className="font-semibold text-ink">still owed {formatCurrency(owed)}</span>.
            </p>

            {qr ? (
              <div className="mt-5 space-y-4 text-center">
                {qrPaid ? (
                  <p role="status" className="rounded-lg bg-sage-pale px-4 py-6 text-sage font-semibold flex items-center justify-center gap-2">
                    <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                    {formatCurrency(qr.amount)} received.{owed > 0 ? ` ${formatCurrency(owed)} is still owed.` : ' The bill is paid in full.'}
                  </p>
                ) : qrExpired ? (
                  <p role="alert" className="rounded-lg bg-terra-pale px-4 py-6 text-sm text-terra">This QR code has expired. Close this and make a new one.</p>
                ) : (
                  <>
                    <p role="status" className="text-sm text-ink-muted">Ask the guest to scan this with any UPI app and pay <span className="font-semibold text-ink">{formatCurrency(qr.amount)}</span>. It is added to this bill by itself once they pay.</p>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={qr.imageUrl} alt={`UPI QR code to pay ${formatCurrency(qr.amount)}`} className="mx-auto w-56 h-56 rounded-lg border border-stone-200 bg-white object-contain" />
                    <p className="text-sm text-ink-muted">Waiting for payment… expires in {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</p>
                  </>
                )}
                <Button className="w-full" variant={qrPaid ? 'primary' : 'ghost'} onClick={() => { closePay(); fetchBills(); }}>{qrPaid ? 'Done' : 'Cancel and close'}</Button>
              </div>
            ) : link ? (
              <div className="mt-5 space-y-4">
                <p role="status" className="rounded-lg bg-sage-pale px-4 py-3 text-sm text-sage font-medium">
                  Payment link for {formatCurrency(link.amount)} is ready. Send it to the guest. The payment is added to this bill by itself once they pay.
                </p>
                <Input label="Payment link" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
                <div className="flex gap-3">
                  <Button variant="ghost" className="flex-1" onClick={copyLink}>
                    <Copy className="w-4 h-4" aria-hidden="true" />
                    {copied ? 'Copied' : 'Copy link'}
                  </Button>
                  <a href={link.url} target="_blank" rel="noopener noreferrer" className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg border border-stone-200 px-4 py-2 text-sm font-semibold text-ink hover:bg-stone-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber">
                    <Link2 className="w-4 h-4" aria-hidden="true" />
                    Open link
                  </a>
                </div>
                <Button className="w-full" onClick={() => { closePay(); fetchBills(); }}>Done</Button>
              </div>
            ) : (
            <>
            <div className="mt-5 space-y-4">
              <div>
                <Input
                  label={isOnline(form.method) ? 'Amount to collect (₹)' : 'Amount received (₹)'}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
                {selected && depositFor(selected) > 0 && Number(form.amount) === depositFor(selected) && depositFor(selected) !== owed && (
                  <p className="mt-1.5 text-sm text-ink-muted">Suggested deposit ({paySettings.depositPercent}% of the stay). Change it if the guest pays a different amount.</p>
                )}
                {Number(form.amount) !== owed && (
                  <button type="button" onClick={() => setForm({ ...form, amount: plain(owed) })} className="mt-1.5 text-sm font-medium text-amber-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber rounded">
                    Use the full {formatCurrency(owed)}
                  </button>
                )}
              </div>
              <Select label="Paid by" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })} options={methodOptions} />
              {form.method === 'upi' && paySettings.directUpiQr && paySettings.upiId && (
                <button
                  type="button"
                  onClick={() => openDirectUpiQr(Number(form.amount) > 0 ? Number(form.amount) : owed)}
                  className="w-full py-2.5 px-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium hover:bg-emerald-100 flex items-center justify-center gap-2 transition-colors"
                >
                  <QrCode className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                  Show UPI QR Code ({formatCurrency(Number(form.amount) > 0 ? Number(form.amount) : owed)})
                </button>
              )}
              {form.method !== 'cash' && !isOnline(form.method) && (
                <Input label={`${REFERENCE_LABEL[form.method]} (optional)`} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
              )}
              <Input label="Note (optional)" placeholder="For example: advance for the stay" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </div>

            {payError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{payError}</p>}
            <div className="mt-6 space-y-3">
              <Button className="w-full" onClick={handleRecordPayment} isLoading={paying}>
                {paying ? 'Saving…' : form.method === 'razorpay_qr' ? 'Show QR code' : form.method === 'razorpay' ? 'Create payment link' : 'Save payment'}
              </Button>
              <Button variant="ghost" className="w-full" onClick={closePay} disabled={paying}>
                Cancel
              </Button>
            </div>
            </>
            )}
          </>
        )}
      </Dialog>

      {/* Charge to room */}
      <Dialog open={showRoom && !!selected} onClose={() => setShowRoom(false)} labelledBy="room-title" dismissible={!posting} className="p-8 max-w-md w-full">
        {selected && (
          <>
            <h2 id="room-title" className="text-2xl font-bold text-ink">Charge to room</h2>
            <p className="text-ink-muted mt-2">
              Moves this bill ({formatCurrency(selected.totalAmount)}) onto a guest&apos;s stay, so they pay for it at check-out and it appears on their invoice. It can&apos;t be undone.
            </p>
            <div className="mt-5">
              {inHouse === null ? (
                <p className="text-sm text-ink-muted">Loading guests…</p>
              ) : inHouse.length === 0 ? (
                <p className="rounded-lg bg-amber-pale px-4 py-3 text-sm text-amber-deep">No guest is checked in with an open bill. Charges can only go to a guest who is staying and hasn&apos;t been invoiced yet.</p>
              ) : (
                <Select
                  label="Guest"
                  value={roomBillId}
                  onChange={(e) => setRoomBillId(e.target.value)}
                  placeholder="Choose a room"
                  options={inHouse.map(b => ({ value: b.id, label: `Room ${b.stay?.roomNumber ?? '?'} · ${b.guestName}` }))}
                />
              )}
            </div>
            {roomError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{roomError}</p>}
            <div className="mt-6 space-y-3">
              <Button className="w-full" onClick={postToRoom} isLoading={posting} disabled={!roomBillId}>{posting ? 'Charging…' : 'Charge to room'}</Button>
              <Button variant="ghost" className="w-full" onClick={() => setShowRoom(false)} disabled={posting}>Cancel</Button>
            </div>
          </>
        )}
      </Dialog>

      {/* Charge to a customer account */}
      <Dialog open={showAccount && !!selected} onClose={() => setShowAccount(false)} labelledBy="account-title" dismissible={!charging} className="p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
        {selected && (
          <>
            <h2 id="account-title" className="text-2xl font-bold text-ink">Charge to customer account</h2>
            <p className="text-ink-muted mt-2">
              Puts {formatCurrency(owed)} on a regular customer&apos;s account. They pay it later and you record that on their ledger page.
            </p>
            <div className="mt-5 space-y-4">
              {accounts === null ? (
                <p className="text-sm text-ink-muted">Loading customers…</p>
              ) : !addingCustomer ? (
                <>
                  <Input
                    label="Customer ID"
                    inputMode="numeric"
                    autoFocus
                    maxLength={30}
                    value={codeInput}
                    onChange={(e) => { setCodeInput(e.target.value); setAccountError(''); }}
                    placeholder="4-digit ID, or type a name or phone"
                  />
                  {matched && (
                    <div className="rounded-lg bg-sage-pale px-4 py-3 text-sm text-ink" role="status">
                      <div className="font-semibold">{matched.name} <span className="font-normal text-ink-muted">· ID {matched.code} · {matched.phone}</span></div>
                      <div className="text-ink-muted">
                        {matched.balance > 0 ? `Owes ${formatCurrency(matched.balance)} already` : 'Nothing owed'}
                        {matched.creditLimit !== null ? ` · limit ${formatCurrency(matched.creditLimit)}` : ''}
                      </div>
                    </div>
                  )}
                  {!matched && /^\d{4}$/.test(codeInput.trim()) && (
                    <p role="status" className="rounded-lg bg-amber-pale px-4 py-3 text-sm text-amber-deep">No customer has ID {codeInput.trim()}.</p>
                  )}
                  {!matched && suggestions.length > 0 && (
                    <ul className="space-y-1" aria-label="Matching customers">
                      {suggestions.map(a => (
                        <li key={a.id}>
                          <button type="button" onClick={() => setCodeInput(String(a.code))} className="w-full text-left rounded-lg border border-stone-200 px-3 py-2 text-sm hover:bg-stone-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber">
                            <span className="font-medium text-ink">{a.name}</span>
                            <span className="text-ink-muted"> · ID {a.code} · {a.phone}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button type="button" onClick={() => { setAddingCustomer(true); setAccountError(''); }} className="text-sm font-medium text-amber-deep hover:underline">
                    + Add a new customer
                  </button>
                </>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-ink-muted">A 4-digit customer ID is given automatically. Use it next time instead of searching.</p>
                  <Input label="Name" autoFocus value={newCustomer.name} onChange={(e) => setNewCustomer({ ...newCustomer, name: e.target.value })} maxLength={100} />
                  <Input label="Mobile number" inputMode="tel" value={newCustomer.phone} onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })} placeholder="10-digit number" />
                  <button type="button" onClick={() => { setAddingCustomer(false); setAccountError(''); }} className="text-sm font-medium text-amber-deep hover:underline">
                    Back to customer ID
                  </button>
                </div>
              )}
              {canOverride && (
                <label className="flex items-start gap-2 text-sm text-ink-soft cursor-pointer">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-teal-700" checked={overrideLimit} onChange={(e) => setOverrideLimit(e.target.checked)} />
                  Charge even if it takes them over their credit limit
                </label>
              )}
            </div>
            {accountError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{accountError}</p>}
            <div className="mt-6 space-y-3">
              <Button
                className="w-full"
                onClick={chargeToAccount}
                isLoading={charging}
                disabled={addingCustomer ? !newCustomer.name.trim() || !newCustomer.phone.trim() : !matched}
              >
                {charging ? 'Charging…' : addingCustomer ? 'Add customer and charge' : 'Charge to account'}
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => setShowAccount(false)} disabled={charging}>Cancel</Button>
            </div>
          </>
        )}
      </Dialog>

      {/* Issue invoice */}
      <Dialog open={showInvoice && !!selected} onClose={() => setShowInvoice(false)} labelledBy="invoice-title" dismissible={!issuing} className="p-8 max-w-md w-full max-h-[90vh] overflow-y-auto">
        {selected && (
          <>
            <h2 id="invoice-title" className="text-2xl font-bold text-ink">Issue invoice</h2>
            <p className="text-ink-muted mt-2">
              For {formatCurrency(selected.totalAmount)}. Once issued the invoice gets its number and can&apos;t be changed, so check who it is made out to. For a business guest, add their GSTIN.
            </p>
            <div className="mt-5 space-y-4">
              <Input label="Billed to" value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} />
              <Input label="Guest or company GSTIN (optional)" placeholder="29ABCDE1234F1Z5" value={buyer.gstin} onChange={(e) => setBuyer({ ...buyer, gstin: e.target.value.toUpperCase() })} />
              <Select
                label="Guest's state (optional)"
                value={buyer.stateCode}
                onChange={(e) => setBuyer({ ...buyer, stateCode: e.target.value })}
                options={[{ value: '', label: 'Same as the hotel, or from the GSTIN' }, ...GST_STATES.map(st => ({ value: st.code, label: `${st.name} (${st.code})` }))]}
              />
              <Input label="Address (optional)" value={buyer.address} onChange={(e) => setBuyer({ ...buyer, address: e.target.value })} />
            </div>
            {invoiceError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{invoiceError}</p>}
            <div className="mt-6 space-y-3">
              <Button className="w-full" onClick={issueInvoice} isLoading={issuing}>{issuing ? 'Issuing…' : 'Issue invoice'}</Button>
              <Button variant="ghost" className="w-full" onClick={() => setShowInvoice(false)} disabled={issuing}>Cancel</Button>
            </div>
          </>
        )}
      </Dialog>

      {/* Direct UPI QR Code Dialog */}
      <Dialog
        open={showDirectUpiQr && !!directUpiQrData}
        onClose={() => setShowDirectUpiQr(false)}
        labelledBy="upi-qr-title"
        className="p-8 max-w-md w-full"
      >
        {directUpiQrData && (
          <div className="space-y-4 text-center">
            <div className="flex items-center justify-between pb-2 border-b border-stone-200 text-left">
              <div>
                <h2 id="upi-qr-title" className="text-xl font-bold text-ink">Scan & Pay via UPI</h2>
                <p className="text-sm text-ink-muted">{selected?.guestName}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowDirectUpiQr(false)}
                className="p-1 rounded-full text-stone-400 hover:text-stone-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber"
                aria-label="Close"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <div className="bg-stone-50 p-4 rounded-xl border border-stone-200 flex flex-col items-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={directUpiQrData.imageUrl}
                alt={`UPI QR code to pay ${formatCurrency(directUpiQrData.amount)}`}
                className="w-64 h-64 rounded-lg bg-white p-2 shadow-sm border border-stone-100 object-contain"
              />
              <div className="mt-3 text-2xl font-bold text-ink">
                {formatCurrency(directUpiQrData.amount)}
              </div>
              <p className="text-xs text-ink-muted mt-1">
                Scan with Google Pay, PhonePe, Paytm, BHIM, Cred, or any UPI app
              </p>
            </div>

            <div className="text-left text-xs bg-stone-100/70 p-3 rounded-lg space-y-1 text-ink-soft">
              <div><span className="font-semibold text-ink">Payee:</span> {directUpiQrData.payeeName} ({directUpiQrData.upiId})</div>
              <div><span className="font-semibold text-ink">Transaction Note:</span> {directUpiQrData.note}</div>
            </div>

            <div className="space-y-2 pt-2">
              <Button
                className="w-full"
                onClick={() => {
                  setShowDirectUpiQr(false);
                  setForm({
                    ...form,
                    method: 'upi',
                    amount: plain(directUpiQrData.amount),
                    reference: '',
                    note: directUpiQrData.note,
                  });
                  setShowPay(true);
                }}
              >
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                Record payment received
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => setShowDirectUpiQr(false)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      {/* Split Bill Dialog */}
      <Dialog
        open={showSplit && !!selected}
        onClose={() => setShowSplit(false)}
        labelledBy="split-bill-title"
        dismissible={!splitting}
        className="p-8 max-w-md w-full"
      >
        {selected && (
          <>
            <h2 id="split-bill-title" className="text-2xl font-bold text-ink">Split bill</h2>
            <p className="mt-2 text-ink-muted">
              Divide {formatCurrency(selected.totalAmount)} evenly across guests. The original bill is closed and replaced by equal parts.
            </p>
            <div className="mt-5">
              <Select
                label="Split into"
                value={splitParts}
                onChange={(e) => setSplitParts(e.target.value)}
                options={[2, 3, 4, 5, 6, 8, 10].map((n) => ({
                  value: String(n),
                  label: `${n} equal bills (~${formatCurrency(selected.totalAmount / n)} each)`,
                }))}
              />
            </div>
            {splitError && <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{splitError}</p>}
            <div className="mt-6 space-y-3">
              <Button className="w-full" onClick={handleSplitBill} isLoading={splitting} disabled={splitting}>
                {splitting ? 'Splitting…' : `Split into ${splitParts} bills`}
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => setShowSplit(false)} disabled={splitting}>
                Cancel
              </Button>
            </div>
          </>
        )}
      </Dialog>

      {/* Email Receipt Dialog */}
      <Dialog
        open={showEmailReceipt && !!selected}
        onClose={() => setShowEmailReceipt(false)}
        labelledBy="email-receipt-title"
        dismissible={!sendingReceipt}
        className="p-8 max-w-md w-full"
      >
        <h2 id="email-receipt-title" className="text-2xl font-bold text-ink">Email receipt</h2>
        <p className="mt-2 text-ink-muted">
          Send a digital copy of {selected?.guestName ? `${selected.guestName}'s` : 'this'} bill ({formatCurrency(selected?.totalAmount || 0)}).
        </p>
        <div className="mt-5">
          <Input
            label="Recipient email address"
            type="email"
            placeholder="guest@example.com"
            value={receiptEmail}
            onChange={(e) => setReceiptEmail(e.target.value)}
          />
        </div>
        {emailReceiptError && (
          <p role="alert" className="mt-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">{emailReceiptError}</p>
        )}
        <div className="mt-6 space-y-3">
          <Button className="w-full" onClick={sendReceiptEmail} isLoading={sendingReceipt}>
            {sendingReceipt ? 'Sending…' : 'Send receipt'}
          </Button>
          <Button variant="ghost" className="w-full" onClick={() => setShowEmailReceipt(false)} disabled={sendingReceipt}>
            Cancel
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

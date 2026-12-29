import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Check, GraduationCap, Loader2, Lock, Mail, Search, ShieldCheck, Smartphone, Zap } from 'lucide-react';
import { PageHeader } from '../../components/ui/PageHeader';
import { PaymentMethodSelector } from '../../components/add-funds/PaymentMethodSelector';
import { api, errorMessage, newIdempotencyKey } from '../../lib/api';
import { classifyGateway, openCheckout, preloadCheckout, type PaymentCheck } from '../../lib/paystack';
import { StillConfirming } from '../../components/checkout/StillConfirming';
import { maskEmail, reviewBeforePay } from '../../components/checkout/ReviewPay';
import { maskPhone } from '@profjero/shared';
import { useApi } from '../../lib/useApi';
import { useAuth } from '../../lib/auth';
import { formatGhs } from '../../lib/format';
import { PromoCodeField, SalePrice, type AppliedPromo } from '../../components/ui/PromoCodeField';
import { usePromoCodesAvailable } from '../../lib/promotions';
import { inputClass, labelClass } from '../../components/ui/buttons';
import { EXAM_BLURB, saveCheckerKey, type CheckerCatalog, type CustomerCheckerOrder } from '../../lib/checkers';
import { cn } from '../../lib/utils';
import { useCheckerPaths } from '../../lib/checkerPaths';
import type { CustomerProfileData } from '../../lib/hooks';

type Exam = 'bece' | 'wassce';

/**
 * Buy a BECE or WASSCE results checker. No account needed: the serial and
 * PIN appear on the next page, and are texted to the number given. Signed-in
 * customers buy through their account so the order is in their history.
 */
/** The phone the PIN is texted to, masked, when there is one. */
const PHONE_ROW = (o: { phone?: string | null; email?: string | null }): Array<[string, string]> => [
  ...(o.phone ? [['Phone', maskPhone(o.phone)] as [string, string]] : []),
  ...(maskEmail(o.email) ? [['Receipt to', maskEmail(o.email)!] as [string, string]] : []),
];

export function BuyCheckerPage() {
  const paths = useCheckerPaths();
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const catalog = useApi<CheckerCatalog>('/public/checkers');
  const [exam, setExam] = useState<Exam | null>(null);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [method, setMethod] = useState<'mobile_money' | 'card'>('mobile_money');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closedNote, setClosedNote] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  /** What the customer sees for that payment: the short reference when there is one. */
  const [unconfirmedRef, setUnconfirmedRef] = useState<string | null>(null);
  /** Our server verifies this one payment with the gateway (same check as admin's). */
  const checkPayment = useCallback(async (orderId: string): Promise<PaymentCheck> => {
    const base = isAuthenticated ? '/customer/checkers/orders' : '/public/checkers/orders';
    const r = await api.post<{ order: CustomerCheckerOrder; gatewayStatus?: string | null }>(`${base}/${encodeURIComponent(orderId)}/refresh`, {});
    if (r.order.paymentStatus === 'paid' || r.order.orderStatus !== 'pending_payment') return 'paid';
    return classifyGateway(r.gatewayStatus);
  }, [isAuthenticated]);
  const checkUnconfirmed = useCallback(() => checkPayment(unconfirmed ?? ''), [checkPayment, unconfirmed]);
  const [keyFor, setKeyFor] = useState<{ sig: string; key: string } | null>(null);

  // Signed in: start with the account's phone and email (both can be changed).
  const prefilled = useRef(false);
  useEffect(() => {
    if (!isAuthenticated || prefilled.current) return;
    prefilled.current = true;
    api
      .get<CustomerProfileData>('/customer/me')
      .then(({ customer }) => {
        if (customer.phone) setPhone((p) => p || localPhone(customer.phone!));
        if (customer.email) setEmail((e) => e || customer.email);
      })
      .catch(() => { /* typing them in still works */ });
  }, [isAuthenticated]);

  const items = catalog.data?.items ?? [];
  const selected = items.find((i) => i.exam === exam) ?? null;
  const codesAvailable = usePromoCodesAvailable();
  const [promo, setPromo] = useState<AppliedPromo | null>(null);
  const salePrice = selected?.sale?.priceGhs ?? selected?.priceGhs ?? null;
  const appliedPromo = promo && salePrice !== null && promo.priceGhs < salePrice ? promo : null;
  const totalGhs = appliedPromo?.priceGhs ?? salePrice;
  const anyAvailable = items.some((i) => i.available);
  const normalized = localPhone(phone);
  const validPhone = /^0\d{9}$/.test(normalized);
  const emailOk = email.trim() === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const canPay = Boolean(selected?.available && validPhone && emailOk && !busy);

  const pay = async () => {
    if (!selected || !canPay) return;
    setBusy(true);
    setError(null);
    setClosedNote(null);
    setUnconfirmed(null);
    // Same choices → same key, so a double tap or retry never makes a second order.
    const sig = `${selected.exam}|${normalized}|${email.trim().toLowerCase()}|${isAuthenticated}`;
    const key = keyFor?.sig === sig ? keyFor.key : newIdempotencyKey('checker');
    setKeyFor({ sig, key });
    try {
      const res = await api.post<{ order: CustomerCheckerOrder; checkoutUrl: string; accessCode?: string | null; accessKey: string }>(
        isAuthenticated ? '/customer/checkers/orders' : '/public/checkers/orders',
        { exam: selected.exam, phone: normalized, method, ...(promo ? { promoCode: promo.code } : {}), ...(email.trim() ? { email: email.trim() } : {}) },
        { idempotencyKey: key },
      );
      saveCheckerKey(res.order.id, res.accessKey);
      const go = await reviewBeforePay({
        title: `${selected.name} results checker`,
        subtitle: 'Serial and PIN',
        badge: selected.name.slice(0, 5).toUpperCase(),
        reference: res.order.ref ?? null,
        rows: [['Checker', selected.name], ...(PHONE_ROW(res.order))],
        totalGhs: totalGhs ?? 0,
        method,
        steps: [
          ['Approve the payment', method === 'card' ? 'Enter your card details in the secure payment window.' : 'In the secure payment window, then on your phone with your Mobile Money PIN.'],
          ['Get your serial and PIN', 'They appear on screen as soon as the payment is confirmed.'],
          ['Find it again any time', res.order.ref ? `With your reference ${res.order.ref} and your phone number.` : 'From your order link.'],
        ],
        note: "If a PIN can't be issued, you get your money back automatically.",
      });
      if (!go) {
        setBusy(false);
        setClosedNote('Not paid yet. Nothing was charged: you can pay whenever you are ready.');
        return;
      }
      const outcome = await openCheckout(res.accessCode, res.checkoutUrl, { item: `${selected.name} results checker` }, { check: () => checkPayment(res.order.id) });
      if (outcome === 'paid') navigate(paths.order(res.order.id));
      else if (outcome === 'unconfirmed') {
        setBusy(false);
        setUnconfirmed(res.order.id);
        setUnconfirmedRef(res.order.ref ?? null);
      } else if (outcome === 'closed') {
        setBusy(false);
        setClosedNote('Payment window closed. Nothing was charged — you can pay whenever you are ready.');
      }
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      catalog.refresh();
    }
  };

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 space-y-6 flex-1 max-w-5xl w-full mx-auto">
      <PageHeader
        icon={GraduationCap}
        title="Results checkers"
        subtitle="Buy a BECE or WASSCE results checker. Your serial and PIN appear right after payment, and we text them to you."
        actions={
          <Link to={paths.mine} className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
            <Search className="w-3.5 h-3.5" strokeWidth={2} /> {paths.inApp ? 'My checkers' : 'Find my checker'}
          </Link>
        }
      />

      {catalog.data?.banner && (
        <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 text-sm text-blue-900 dark:text-blue-100">
          <GraduationCap className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
          {catalog.data.banner}
        </div>
      )}

      {catalog.error && !catalog.data ? (
        <div role="alert" className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm text-slate-600 dark:text-slate-300">
          Couldn't load checkers. {errorMessage(catalog.error)}{' '}
          <button type="button" onClick={catalog.refresh} className="font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Try again</button>
        </div>
      ) : !catalog.data ? (
        <div className="p-10 flex justify-center" aria-busy="true"><Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" /></div>
      ) : !anyAvailable ? (
        <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center">
          <GraduationCap className="w-10 h-10 mx-auto text-[#1764e0] dark:text-blue-400" strokeWidth={1.5} />
          <h2 className="mt-3 text-base font-bold text-slate-900 dark:text-slate-100">Results checkers are back soon</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">They're temporarily unavailable. Please check back shortly.</p>
          <Link to={paths.mine} className="mt-4 inline-block text-sm font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Already bought one? Find it here</Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 space-y-6">
            <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 sm:p-6">
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">1. Choose the exam</h2>
              <div role="radiogroup" aria-label="Exam" className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                {items.map((i) => {
                  const on = exam === i.exam;
                  return (
                    <button
                      key={i.exam}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={!i.available}
                      onClick={() => { setExam(i.exam); setPromo(null); preloadCheckout(); }}
                      className={cn(
                        'relative text-left p-4 rounded-xl border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1764e0] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900',
                        on ? 'border-[#1764e0] bg-blue-50/60 dark:bg-blue-500/10' : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600',
                        !i.available && 'opacity-60 cursor-not-allowed',
                      )}
                    >
                      {on && <Check className="absolute top-3 right-3 w-4 h-4 text-[#1764e0] dark:text-blue-400" strokeWidth={3} aria-hidden="true" />}
                      <div className="text-lg font-extrabold text-slate-900 dark:text-slate-100">{i.name}{i.sale && <span className="ml-2 align-middle text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-100">{i.sale.badge ?? 'Offer'}</span>}</div>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{EXAM_BLURB[i.exam]}</div>
                      <div className="mt-3 text-xl font-extrabold text-slate-900 dark:text-white">
                        {i.available && i.priceGhs !== null ? <SalePrice priceGhs={i.sale?.priceGhs ?? i.priceGhs} wasGhs={i.sale ? i.priceGhs : null} /> : <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">Temporarily unavailable</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 sm:p-6 space-y-4">
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">2. Where should we send it?</h2>
              <div>
                <label htmlFor="chk-phone" className={labelClass}>Phone number</label>
                <div className="relative">
                  <Smartphone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" aria-hidden="true" />
                  <input id="chk-phone" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setError(null); }}
                    placeholder="024 123 4567" className={cn(inputClass, 'pl-9 text-base sm:text-sm')} aria-describedby="chk-phone-hint" aria-invalid={phone.length > 0 && !validPhone} />
                </div>
                <p id="chk-phone-hint" className={cn('mt-1 text-xs', phone.length > 0 && !validPhone ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400')}>
                  {phone.length > 0 && !validPhone ? 'Enter a 10-digit Ghana number, e.g. 024 123 4567.' : 'We text the serial and PIN here. Any network.'}
                </p>
              </div>
              <div>
                <label htmlFor="chk-email" className={labelClass}>Email <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span></label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" aria-hidden="true" />
                  <input id="chk-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com" className={cn(inputClass, 'pl-9 text-base sm:text-sm')} aria-invalid={!emailOk} />
                </div>
                {!emailOk && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">Enter a valid email address, or leave it empty.</p>}
              </div>
            </section>
          </div>

          <aside className="lg:col-span-5 lg:sticky lg:top-20 space-y-4">
            <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 sm:p-6 space-y-4">
              <PaymentMethodSelector selected={method} onSelect={setMethod} step={3} />
              <dl className="text-sm space-y-1.5 border-t border-slate-100 dark:border-slate-800 pt-3">
                <div className="flex justify-between gap-3"><dt className="text-slate-500 dark:text-slate-400">Checker</dt><dd className="font-semibold text-slate-900 dark:text-slate-100">{selected ? selected.name : '—'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-slate-500 dark:text-slate-400">Send to</dt><dd className="font-semibold text-slate-900 dark:text-slate-100">{validPhone ? displayPhone(normalized) : "—"}</dd></div>
                <div className="flex justify-between gap-3 text-base"><dt className="font-semibold text-slate-700 dark:text-slate-200">Price</dt><dd className="font-extrabold text-slate-900 dark:text-white" data-testid="checker-total">{totalGhs !== null && selected?.priceGhs != null ? <SalePrice priceGhs={totalGhs} wasGhs={totalGhs < selected.priceGhs ? selected.priceGhs : null} /> : '—'}</dd></div>
              </dl>
              {codesAvailable && <PromoCodeField item={selected ? { service: 'checkers', exam: selected.exam } : null} applied={promo} onChange={setPromo} phone={validPhone ? normalized : undefined} />}
              {error && <p role="alert" className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300"><AlertTriangle className="w-4 h-4 shrink-0" />{error}</p>}
              {unconfirmed && (
                <StillConfirming
                  reference={unconfirmedRef ?? unconfirmed}
                  check={checkUnconfirmed}
                  onPaid={() => navigate(paths.order(unconfirmed))}
                  ordersHref={paths.inApp ? paths.mine : paths.order(unconfirmed)}
                  ordersLabel={paths.inApp ? 'My checkers' : 'your order page'}
                />
              )}
              {closedNote && !unconfirmed && <p role="status" className="text-xs text-slate-600 dark:text-slate-300">{closedNote}</p>}
              <button type="button" onClick={pay} disabled={!canPay}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-bold disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1764e0] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" strokeWidth={2.2} />}
                {totalGhs !== null ? `Pay ${formatGhs(totalGhs)}` : 'Choose an exam'}
              </button>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                By paying you agree to our <Link to="/terms" className="underline">Terms</Link>.
              </p>
            </section>
            <ul className="text-xs text-slate-600 dark:text-slate-300 space-y-2 px-1">
              <li className="flex gap-2"><Zap className="w-4 h-4 text-[#1764e0] dark:text-blue-400 shrink-0" aria-hidden="true" />Serial and PIN on screen right after payment, and by SMS.</li>
              <li className="flex gap-2"><ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />If we can't get your checker, you're refunded in full automatically.</li>
              <li className="flex gap-2"><Search className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />Lost it? Find it again with your order ID or phone number.</li>
            </ul>
          </aside>
        </div>
      )}
    </main>
  );
}

/** "+233 24 123 4567", "0241234567", "241234567" → "0241234567" (other input passes through). */
function localPhone(input: string): string {
  let d = input.replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('233') && d.length === 12) return `0${d.slice(3)}`;
  if (d.length === 9 && !d.startsWith('0')) return `0${d}`;
  return d;
}

/** "0241234567" → "024 123 4567". */
/** 0241234567 or 233241234567 → "024 123 4567". */
export function displayPhone(phone: string): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  const local = /^233\d{9}$/.test(digits) ? `0${digits.slice(3)}` : digits;
  return /^0\d{9}$/.test(local) ? `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}` : phone;
}

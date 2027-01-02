import { whenActive } from '../../lib/activity';
import { PromoRows } from '../../components/ui/PromoLine';
import { OffersSecondChance } from '../../components/checkout/OffersSecondChance';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Camera, Check, CheckCircle2, KeyRound, Copy, ExternalLink, GraduationCap, Hourglass, Loader2, MessageSquare, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDateTime, formatGhs } from '../../lib/format';
import { Badge } from '../../components/ui/Badge';
import { checkerStatus, loadCheckerKey, saveCheckerKey, type CheckerPin, type CustomerCheckerOrder } from '../../lib/checkers';
import { displayPhone } from './BuyCheckerPage';
import { useCheckerPaths } from '../../lib/checkerPaths';
import { RefChip } from '../../components/ui/RefChip';

const FINAL = new Set(['delivered', 'refunded', 'cancelled']);

/**
 * One results checker order. Shows the serial and PIN once it's ready, to
 * whoever holds the order's private key (from the texted link, or saved on
 * this device at checkout) or to the signed-in account that bought it.
 * Anyone with just the order ID sees the status only.
 */
export function CheckerOrderPage() {
  const paths = useCheckerPaths();
  const { orderId = '' } = useParams();
  const { hash } = useLocation();
  const { isAuthenticated, isReady } = useAuth();
  const [order, setOrder] = useState<CustomerCheckerOrder | null>(null);
  const [pins, setPins] = useState<CheckerPin[]>([]);
  const [noAccess, setNoAccess] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resend, setResend] = useState<{ busy: boolean; note: string | null }>({ busy: false, note: null });
  const started = useRef(Date.now());
  const paidRef = useRef(false);

  // A key in the link (#k=…) wins; keep it on this device and drop it from the address bar.
  const linkKey = /(?:^#|&)k=([A-Za-z0-9_-]{16,128})/.exec(hash)?.[1] ?? null;
  useEffect(() => {
    if (linkKey && orderId) {
      saveCheckerKey(orderId, linkKey);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [linkKey, orderId]);
  // A key found with the order ID + phone ("Find my checker") on this page.
  const [foundKey, setFoundKey] = useState<string | null>(null);
  const key = foundKey ?? linkKey ?? loadCheckerKey(orderId);

  const load = useCallback(async (): Promise<CustomerCheckerOrder | null> => {
    if (key) {
      try {
        const r = await api.post<{ order: CustomerCheckerOrder; pins: CheckerPin[] }>(`/public/checkers/orders/${encodeURIComponent(orderId)}/pins`, { key });
        setPins(r.pins);
        setNoAccess(false);
        return r.order;
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 403) throw err;
      }
    }
    if (isAuthenticated) {
      try {
        const r = await api.get<{ order: CustomerCheckerOrder; pins: CheckerPin[] }>(`/customer/checkers/orders/${encodeURIComponent(orderId)}`, { fresh: true });
        setPins(r.pins);
        setNoAccess(false);
        return r.order;
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 404) throw err;
      }
    }
    const r = await api.get<{ order: CustomerCheckerOrder }>(`/public/checkers/orders/${encodeURIComponent(orderId)}`, { fresh: true });
    setNoAccess(true);
    return r.order;
  }, [key, orderId, isAuthenticated]);

  useEffect(() => {
    if (!orderId || !isReady) return;
    let cancelled = false;
    let timer: number | undefined;
    started.current = Date.now();
    const tick = async () => {
      let next = 15_000;
      try {
        const o = await load();
        if (cancelled) return;
        setOrder(o);
        paidRef.current = o?.paymentStatus === 'paid';
        setError(null);
        if (!o) return;
        // Not final yet: ask the server to check the payment / continue the purchase.
        if (!FINAL.has(o.orderStatus) && o.paymentStatus !== 'failed' && o.paymentStatus !== 'abandoned') {
          void api.post(`/public/checkers/orders/${encodeURIComponent(orderId)}/refresh`).catch(() => undefined);
        }
        if (FINAL.has(o.orderStatus) || (o.orderStatus === 'pending_payment' && (o.paymentStatus === 'failed' || o.paymentStatus === 'abandoned'))) return;
        const elapsed = Date.now() - started.current;
        // Each check reads the database twice: slow down over time (free daily quota).
        next = elapsed < 120_000 ? 7000 : elapsed < 30 * 60_000 ? 60_000 : 300_000;
        if (document.visibilityState === 'hidden') next = Math.max(next, 300_000);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) { setNotFound(true); return; }
        if (err instanceof ApiError && err.status === 429) setError('Too many tries on this order. Please wait an hour, or use the link we texted you.');
        else setError(errorMessage(err));
        next = 30_000;
      }
      // Nobody looking (tab hidden or idle 10 minutes): wait until they come back, then check once.
      // Payment not confirmed yet: never pause (the customer may be inside Paystack's window,
      // where our page sees no activity). Once paid, checks wait while nobody is looking.
      timer = window.setTimeout(() => {
        if (!paidRef.current) return void tick();
        void whenActive().then(() => {
          if (!cancelled) void tick();
        });
      }, next);
    };
    void tick();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [orderId, isReady, load]);

  const doResend = async () => {
    setResend({ busy: true, note: null });
    try {
      // Always to the number on the order, at most once per 10 minutes.
      const r = await api.post<{ sent: boolean; to?: string }>(`/public/checkers/orders/${encodeURIComponent(orderId)}/resend`);
      setResend({ busy: false, note: r.sent ? `Sent again${r.to ? ` to ${r.to}` : ''}. It can take a minute to arrive.` : "Couldn't send the text just now. Please try again shortly." });
    } catch (err) {
      setResend({ busy: false, note: err instanceof ApiError && err.status === 429 ? 'Already sent recently. You can resend once every 10 minutes.' : errorMessage(err) });
    }
  };

  if (notFound) {
    return (
      <Shell>
        <div className="text-center py-6">
          <XCircle className="w-10 h-10 mx-auto text-slate-400" strokeWidth={1.5} />
          <h1 className="mt-3 text-lg font-bold text-slate-900 dark:text-slate-100">Order not found</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Check the order ID, or search with the phone number you used.</p>
          <Link to={paths.mine} className="mt-4 inline-block text-sm font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">{paths.inApp ? 'My checkers' : 'Find my checker'}</Link>
        </div>
      </Shell>
    );
  }
  if (!order) {
    return (
      <Shell>
        <div className="py-10 flex flex-col items-center gap-3" aria-busy="true">
          <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-hidden="true" />
          <p className="text-sm text-slate-500 dark:text-slate-400">{error ?? 'Loading your order…'}</p>
        </div>
      </Shell>
    );
  }

  const status = checkerStatus(order);
  const ready = order.orderStatus === 'delivered';
  return (
    <Shell>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Results checker</p>
          <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">{order.examName}{order.quantity > 1 ? ` × ${order.quantity}` : ''}</h1>
        </div>
        <Badge tone={status.tone} label={status.label} />
      </div>

      <div aria-live="polite">
        {ready && pins.length > 0 && (
          <div className="mt-5 space-y-3">
            {pins.map((p) => <PinCard key={p.n} pin={p} />)}
            <a href={pins[0].website ?? order.website ?? '#'} target="_blank" rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-bold">
              Check results on the official site <ExternalLink className="w-4 h-4" aria-hidden="true" />
            </a>
            <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
              {new URL(pins[0].website ?? order.website ?? 'https://eresults.waecgh.org/').host} · Keep this PIN private. Anyone with it can check these results.
            </p>
            <p className="flex items-start gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-700 dark:text-slate-200">
              <Camera className="w-4 h-4 shrink-0 mt-px" aria-hidden="true" />
              <span><strong>Save or screenshot this page</strong> so you have the serial and PIN if you lose the text. You can also open them again on any phone with your order ID and phone number, under Find my checker.</span>
            </p>
          </div>
        )}
        {ready && noAccess && (
          <>
            <Notice icon={ShieldAlert} tone="info" title="Your checker is ready">
              For your security, the serial and PIN only show on the device you paid on, through the link we texted to {displayPhone(order.phone)}, or after you confirm the phone number below.
            </Notice>
            <UnlockWithPhone orderId={order.id} onKey={(k) => { saveCheckerKey(order.id, k); setFoundKey(k); }} />
          </>
        )}
        {(order.orderStatus === 'processing' || (order.orderStatus === 'pending_payment' && order.paymentStatus !== 'failed' && order.paymentStatus !== 'abandoned')) && (
          <Notice icon={Loader2} spin tone="info" title={order.orderStatus === 'processing' ? 'Getting your checker…' : 'Confirming your payment…'}>
            This usually takes a few seconds. You can keep this page open. We'll also text the serial and PIN to {displayPhone(order.phone)}.
          </Notice>
        )}
        {order.orderStatus === 'on_hold' && (
          <Notice icon={Hourglass} tone="warning" title="Your checker is delayed">
            {order.statusNote ?? "We couldn't get your checker yet and are retrying."}
            {order.holdUntil ? ` If it isn't ready by ${formatDateTime(order.holdUntil)}, you'll be refunded in full automatically.` : ''} We'll text you as soon as it's ready.
          </Notice>
        )}
        {order.orderStatus === 'needs_attention' && (
          <Notice icon={Hourglass} tone="warning" title="We're checking your order">
            Our team is confirming this order. You'll get your checker or a full refund. No need to pay again.
          </Notice>
        )}
        {order.orderStatus === 'refunded' && (
          <Notice icon={RotateCcw} tone="neutral" title="Refunded">
            We couldn't get this checker, so your payment of {formatGhs(order.amountGhs)} was refunded in full. Refunds usually show within a few days, depending on your bank or mobile money provider.
          </Notice>
        )}
        {(order.paymentStatus === 'failed' || order.paymentStatus === 'abandoned' || order.orderStatus === 'cancelled') && order.orderStatus !== 'refunded' && (
          <Notice icon={XCircle} tone="neutral" title="Not paid">
            This order wasn't paid, so nothing was charged. <Link to={paths.buy} className="font-semibold underline">Buy a checker</Link>
          </Notice>
        )}
      </div>

      {error && <p role="alert" className="mt-3 text-xs text-rose-700 dark:text-rose-300">{error}</p>}

      {order.canResend && (
        <div className="mt-5 flex flex-col sm:flex-row sm:items-center gap-2">
          <button type="button" onClick={doResend} disabled={resend.busy}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60">
            {resend.busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <MessageSquare className="w-4 h-4" aria-hidden="true" />}
            Text it to {displayPhone(order.phone)} again
          </button>
          {resend.note && <p role="status" className="text-xs text-slate-600 dark:text-slate-300">{resend.note}</p>}
        </div>
      )}

      {order.paymentStatus === 'paid' && (
        <OffersSecondChance kind="checker" orderId={order.id} active={!/fail|refund|hold|attention|cancel/.test(order.orderStatus)} />
      )}

      <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-2 text-xs border-t border-slate-100 dark:border-slate-800 pt-4">
        <dt className="text-slate-500 dark:text-slate-400">{order.ref ? 'Order reference' : 'Order ID'}</dt><dd className="text-slate-800 dark:text-slate-200 break-all"><RefChip shortRef={order.ref ?? order.id} fullId={order.id} align="right" /></dd>
        <dt className="text-slate-500 dark:text-slate-400">Paid</dt><dd className="text-slate-800 dark:text-slate-200">{formatGhs(order.amountGhs)}</dd>
        <PromoRows promo={order.promo} dt="text-slate-500 dark:text-slate-400" dd="text-emerald-800 dark:text-emerald-300 font-semibold" />
        <dt className="text-slate-500 dark:text-slate-400">Phone</dt><dd className="text-slate-800 dark:text-slate-200">{displayPhone(order.phone)}</dd>
        <dt className="text-slate-500 dark:text-slate-400">Ordered</dt><dd className="text-slate-800 dark:text-slate-200">{formatDateTime(order.createdAt)}</dd>
      </dl>
    </Shell>
  );
}

/** Open the serial and PIN on this device with the phone number used at purchase. */
function UnlockWithPhone({ orderId, onKey }: { orderId: string; onKey: (key: string) => void }) {
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phone.trim()) { setError('Enter the phone number the checker was bought for.'); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ key: string }>('/public/checkers/find', { orderId, phone });
      onKey(r.key);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mt-3 rounded-xl border border-slate-200 dark:border-slate-700 p-4">
      <label htmlFor="unlock-phone" className="text-xs font-semibold text-slate-700 dark:text-slate-200">Phone number used at purchase</label>
      <div className="mt-2 flex flex-col sm:flex-row gap-2">
        <input id="unlock-phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="e.g. 024 123 4567"
          aria-describedby={error ? 'unlock-error' : undefined}
          className="flex-1 min-w-0 px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 text-base sm:text-sm text-slate-900 dark:text-white font-mono" />
        <button type="submit" disabled={busy} className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-bold disabled:opacity-60">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" aria-hidden="true" />} Show my PIN
        </button>
      </div>
      {error && <p id="unlock-error" role="alert" className="mt-2 text-xs text-rose-700 dark:text-rose-300">{error}</p>}
    </form>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const paths = useCheckerPaths();
  return (
    <main className="px-4 sm:px-6 lg:px-8 py-8 flex-1">
      <div className="max-w-xl mx-auto">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 sm:p-7 shadow-sm">{children}</div>
        <div className="mt-4 flex justify-center gap-5 text-xs font-semibold">
          <Link to={paths.buy} className="text-[#1764e0] dark:text-blue-400 hover:underline"><GraduationCap className="inline w-3.5 h-3.5 mr-1" aria-hidden="true" />Buy another checker</Link>
          <Link to={paths.mine} className="text-[#1764e0] dark:text-blue-400 hover:underline">{paths.inApp ? 'My checkers' : 'Find my checker'}</Link>
        </div>
      </div>
    </main>
  );
}

function PinCard({ pin }: { pin: CheckerPin }) {
  return (
    <div className="rounded-xl border-2 border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-500/10 p-4">
      <div className="flex items-center gap-2 text-sm font-bold text-emerald-800 dark:text-emerald-200">
        <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Ready to use{pin.n > 1 ? ` (checker ${pin.n})` : ''}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <CopyField label="Serial number" value={pin.serial} />
        <CopyField label="PIN" value={pin.pin} />
      </div>
    </div>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard blocked: the value is selectable */ }
  };
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">{label}</div>
      <div className="mt-1 flex items-center gap-2">
        <code className="flex-1 min-w-0 select-all break-all rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 px-3 py-2 font-mono text-base font-bold tracking-wider text-slate-900 dark:text-white">{value}</code>
        <button type="button" onClick={copy} aria-label={`Copy ${label}`}
          className="shrink-0 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700">
          {copied ? <Check className="w-4 h-4 text-emerald-600" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
        </button>
      </div>
      <span className="sr-only" aria-live="polite">{copied ? `${label} copied` : ''}</span>
    </div>
  );
}

const TONES = {
  info: 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/30 text-blue-900 dark:text-blue-100',
  warning: 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-900 dark:text-amber-100',
  neutral: 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100',
} as const;

function Notice({ icon: Icon, tone, title, spin, children }: { icon: typeof Loader2; tone: keyof typeof TONES; title: string; spin?: boolean; children: React.ReactNode }) {
  return (
    <div className={`mt-5 flex items-start gap-3 p-4 rounded-xl border ${TONES[tone]}`}>
      <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${spin ? 'animate-spin' : ''}`} aria-hidden="true" />
      <div>
        <p className="text-sm font-bold">{title}</p>
        <p className="mt-0.5 text-sm opacity-90">{children}</p>
      </div>
    </div>
  );
}

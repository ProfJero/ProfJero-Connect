import { whenActive } from '../../lib/activity';
import { canonicalNetwork } from '@profjero/shared';
import { maskPhone } from '@profjero/shared';
import { PromoRows } from '../../components/ui/PromoLine';
import { WhatsAppChannelRow } from '../../components/WhatsAppChannel';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Check, CheckCircle2, CircleDashed, Clock, Copy, CreditCard, Hourglass, Loader2, RefreshCw, RotateCcw, Wifi, XCircle } from 'lucide-react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { formatDateTime, formatGhs, formatPhone } from '../../lib/format';
import { networkStyle } from '../../lib/services';
import { dataOrderStatus } from '../../lib/dataOrders';
import { cn } from '../../lib/utils';
import type { DataOrder } from '../../lib/types';
import { NightNoticeBanner, useNightNotice } from '../../components/NightNotice';
import { DeliveryEstimateLine, useDeliveryEstimates } from '../../components/DeliveryEstimate';

const FINAL = new Set(['delivered', 'refunded']);

/**
 * One data order, live. Used as the return page after checkout
 * (/services/data/complete?reference=…) and as the order detail page.
 * Polls quickly at first, then slows down; stops once the order is final.
 */
export function DataOrderPage({ guest = false }: { guest?: boolean }) {
  const { orderId } = useParams();
  const [params] = useSearchParams();
  const id = orderId ?? params.get('reference') ?? params.get('trxref') ?? '';
  const [order, setOrder] = useState<DataOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(0);
  const estimates = useDeliveryEstimates(order !== null && order.paymentStatus === 'paid' && !['delivered', 'failed', 'refunded'].includes(order.orderStatus));
  const nightMessage = useNightNotice(order !== null && order.paymentStatus === 'paid' && !['delivered', 'failed', 'refunded'].includes(order.orderStatus));
  const started = useRef(0);
  const paidRef = useRef(false);
  const apiBase = guest ? '/public/data' : '/customer/data';
  const shopPath = guest ? '/data' : '/services/data';
  const ordersPath = guest ? '/data/track' : '/services/data/orders';

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    let timer: number | undefined;
    started.current = Date.now();
    const tick = async () => {
      let next: number;
      try {
        setChecking(true);
        const res = await api.post<{ order: DataOrder }>(`${apiBase}/orders/${encodeURIComponent(id)}/refresh`);
        if (cancelled) return;
        setOrder(res.order);
        paidRef.current = res.order.paymentStatus === 'paid';
        setError(null);
        const done = FINAL.has(res.order.orderStatus) ||
          (res.order.orderStatus === 'pending_payment' && (res.order.paymentStatus === 'failed' || res.order.paymentStatus === 'abandoned'));
        if (done) return;
        // Paid and with the network: it's pending — check now and then, not constantly.
        const pending = res.order.paymentStatus === 'paid';
        const elapsed = Date.now() - started.current;
        // Each check reads the database: slow down over time (free daily quota), and much more once delivery is in progress.
        next = pending
          ? elapsed < 120_000 ? 15_000 : elapsed < 30 * 60_000 ? 60_000 : 300_000
          : elapsed < 120_000 ? 7000 : 60_000;
        // A hidden tab checks rarely; the order updates by itself on the server either way.
        if (document.visibilityState === 'hidden') next = Math.max(next, 300_000);
      } catch (err) {
        if (cancelled) return;
        // A wrong order ID won't start existing: stop checking.
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          setChecking(false);
          return;
        }
        setError(errorMessage(err));
        next = 15_000;
      } finally {
        if (!cancelled) setChecking(false);
      }
      // Payment not confirmed yet: never pause (the customer may be inside Paystack's window,
      // where our page sees no activity). Once paid, delivery checks wait while nobody is looking.
      timer = window.setTimeout(() => {
        if (!paidRef.current) return void tick();
        void whenActive().then(() => {
          if (!cancelled) void tick();
        });
      }, next);
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [id, apiBase, manual]);

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(order?.ref ?? id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked — the ID is visible to copy by hand */
    }
  };

  if (!id) {
    return <Shell><p className="text-sm text-slate-600 dark:text-slate-300">No order was specified. <Link className="text-[#1764e0] dark:text-blue-400 font-semibold" to={ordersPath}>Find your order</Link>.</p></Shell>;
  }
  if (notFound && !order) {
    return (
      <Shell>
        <div className="text-center">
          <span className="w-14 h-14 rounded-full mx-auto flex items-center justify-center bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <XCircle className="w-7 h-7" strokeWidth={2} />
          </span>
          <h1 className="mt-4 text-lg font-bold text-slate-900 dark:text-slate-100">Order not found</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            We couldn’t find an order with this ID. Check it and try again, or look it up with the phone number that received the data.
          </p>
          <div className="mt-5 flex flex-col sm:flex-row gap-2 justify-center">
            <Link to={guest ? '/data/track' : ordersPath} className="inline-flex items-center justify-center bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold px-5 py-2.5 rounded-lg">
              {guest ? 'Track an order' : 'My orders'}
            </Link>
            <Link to={shopPath} className="inline-flex items-center justify-center text-xs font-semibold px-5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
              Buy data
            </Link>
          </div>
        </div>
      </Shell>
    );
  }
  if (!order) {
    return (
      <Shell>
        {error ? (
          <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>
        ) : (
          <div className="flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
            <Loader2 className="w-5 h-5 animate-spin text-emerald-600" /> Checking your order…
          </div>
        )}
      </Shell>
    );
  }

  const status = dataOrderStatus(order);
  const paid = order.paymentStatus === 'paid';
  const sending = paid && (order.orderStatus === 'payment_confirmed' || order.orderStatus === 'processing');
  const waiting = order.orderStatus === 'awaiting_approval';
  const verifying = order.orderStatus === 'processing' && Boolean((order as { verificationSince?: string | null }).verificationSince);
  const delayed = order.orderStatus === 'on_hold' || waiting;
  const delivered = order.orderStatus === 'delivered';
  const failedOrRefunded = order.orderStatus === 'failed' || order.orderStatus === 'refunded';
  const unpaidFinal = order.orderStatus === 'pending_payment' && (order.paymentStatus === 'failed' || order.paymentStatus === 'abandoned');

  const heading = delivered
    ? 'Data delivered'
    : order.orderStatus === 'refunded'
      ? 'Refunded'
      : order.orderStatus === 'failed'
        ? 'Not delivered'
        : unpaidFinal
          ? 'Payment not completed'
          : verifying
            ? 'Waiting for MTN verification'
          : waiting
            ? 'Waiting for MTN approval'
            : delayed
            ? 'Delivery delayed'
            : sending
              ? 'Order received — pending'
              : 'Confirming your payment…';

  const steps: Array<{ label: string; icon: typeof CreditCard; state: 'done' | 'active' | 'todo' | 'bad' }> = [
    { label: 'Paid', icon: CreditCard, state: paid ? 'done' : unpaidFinal ? 'bad' : 'active' },
    { label: waiting || verifying ? 'Waiting for MTN' : delayed ? 'Delayed' : 'Pending', icon: Hourglass, state: delivered || failedOrRefunded ? (delivered ? 'done' : 'bad') : sending || delayed ? 'active' : 'todo' },
    { label: order.orderStatus === 'refunded' ? 'Refunded' : 'Delivered', icon: order.orderStatus === 'refunded' ? RotateCcw : Wifi, state: delivered || order.orderStatus === 'refunded' ? 'done' : 'todo' },
  ];

  return (
    <Shell>
      <div className="text-center">
        <span
          className={cn(
            'w-16 h-16 rounded-full mx-auto flex items-center justify-center',
            delivered ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
              : failedOrRefunded || unpaidFinal ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              : sending || delayed ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
              : 'bg-blue-50 text-[#1764e0] dark:bg-blue-500/15 dark:text-blue-300',
          )}
        >
          {delivered ? <CheckCircle2 className="w-8 h-8" strokeWidth={2} />
            : failedOrRefunded || unpaidFinal ? <XCircle className="w-8 h-8" strokeWidth={2} />
            : sending || delayed ? <Hourglass className="w-8 h-8" strokeWidth={2} />
            : <Loader2 className="w-8 h-8 animate-spin" strokeWidth={2} />}
        </span>
        <h1 className="mt-4 text-xl font-bold text-slate-900 dark:text-slate-100">{heading}</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          {order.bundleLabel} to <span className="font-mono font-semibold">{guest ? maskPhone(order.recipientNumber) : formatPhone(order.recipientNumber)}</span>
        </p>
        {order.message && <p className="mt-3 text-xs text-slate-600 dark:text-slate-300 max-w-md mx-auto">{order.message}</p>}
        {sending && !order.message && (
          <p className="mt-3 text-xs text-slate-600 dark:text-slate-300 max-w-md mx-auto">
            Your payment is confirmed and the order has been sent to the network. Most bundles arrive within a few minutes.
            <strong className="font-semibold"> You don’t need to wait on this page</strong>
            {guest ? ' — keep your order ID to track it.' : ' — we’ll notify you when it’s delivered.'}
          </p>
        )}
        {(sending || delayed) && <NightNoticeBanner message={nightMessage} className="mt-3 max-w-md mx-auto text-left" />}
        {sending && <DeliveryEstimateLine estimate={estimates[canonicalNetwork(order.network) ?? order.network]} night={Boolean(nightMessage)} prefix={`Most ${canonicalNetwork(order.network) ?? order.network} orders:`} className="mt-3 max-w-md mx-auto text-left" />}
        {(sending || delayed) && (
          <button
            type="button"
            onClick={() => setManual((n) => n + 1)}
            disabled={checking}
            className="mt-3 inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#1764e0] dark:text-blue-400 hover:underline disabled:opacity-60"
          >
            <RefreshCw className={cn('w-3 h-3', checking && 'animate-spin')} strokeWidth={2.5} /> {checking ? 'Checking…' : 'Check status now'}
          </button>
        )}
      </div>

      <ol className="mt-7 grid grid-cols-3 gap-2" aria-label="Order progress">
        {steps.map((s) => {
          const Icon = s.state === 'done' ? CheckCircle2 : s.state === 'active' ? Clock : s.state === 'bad' ? XCircle : CircleDashed;
          return (
            <li key={s.label} className="flex flex-col items-center gap-1.5 text-center">
              <Icon
                className={cn(
                  'w-6 h-6',
                  s.state === 'done' ? 'text-emerald-600 dark:text-emerald-400'
                    : s.state === 'active' ? 'text-[#1764e0] dark:text-blue-400'
                    : s.state === 'bad' ? 'text-rose-500'
                    : 'text-slate-300 dark:text-slate-600',
                )}
                strokeWidth={2}
              />
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">{s.label}</span>
            </li>
          );
        })}
      </ol>

      <dl className="mt-7 rounded-xl bg-slate-50 dark:bg-slate-800/50 p-4 grid grid-cols-2 gap-y-2.5 gap-x-4 text-xs">
        <dt className="text-slate-500 dark:text-slate-400">Status</dt>
        <dd className="text-right font-semibold text-slate-800 dark:text-slate-100">{status.label}</dd>
        <dt className="text-slate-500 dark:text-slate-400">Network</dt>
        <dd className="text-right"><span className={cn('px-1.5 py-px rounded text-[10px] font-bold', networkStyle(order.network).chip)}>{order.network}</span></dd>
        <dt className="text-slate-500 dark:text-slate-400">Amount</dt>
        <dd className="text-right font-semibold text-slate-800 dark:text-slate-100">{formatGhs(order.amountGhs)}</dd>
        <PromoRows promo={order.promo} dt="text-slate-500 dark:text-slate-400" dd="text-right text-emerald-800 dark:text-emerald-300 font-semibold" />
        <dt className="text-slate-500 dark:text-slate-400">Ordered</dt>
        <dd className="text-right text-slate-700 dark:text-slate-200">{formatDateTime(order.createdAt)}</dd>
        {order.completedAt && (
          <>
            <dt className="text-slate-500 dark:text-slate-400">{delivered ? 'Delivered' : 'Closed'}</dt>
            <dd className="text-right text-slate-700 dark:text-slate-200">{formatDateTime(order.completedAt)}</dd>
          </>
        )}
        <dt className="text-slate-500 dark:text-slate-400">{order.ref ? 'Order reference' : 'Order ID'}</dt>
        <dd className="text-right">
          <button type="button" onClick={copyId} className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-700 dark:text-slate-200 break-all hover:text-[#1764e0] dark:hover:text-blue-400" aria-label="Copy order reference" title={order.ref ? order.id : undefined}>
            {order.ref ?? order.id}
            {copied ? <Check className="w-3 h-3 text-emerald-600 shrink-0" strokeWidth={3} /> : <Copy className="w-3 h-3 shrink-0" strokeWidth={2} />}
          </button>
        </dd>
      </dl>

      {paid && <WhatsAppChannelRow />}

      {guest && (
        <p className="mt-4 text-[11px] text-center text-slate-500 dark:text-slate-400">
          Track this order any time at <Link to="/data/track" className="font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Track order</Link> with the order reference or the phone number.
          {' '}<Link to="/signup" className="font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Create a free account</Link> to keep every order in one place.
        </p>
      )}

      <div className="mt-6 flex flex-col sm:flex-row gap-2 justify-center">
{!waiting && (
        <Link
          to={`${shopPath}?bundle=${encodeURIComponent(order.bundleId)}&number=${encodeURIComponent(order.recipientNumber)}`}
          className="inline-flex items-center justify-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold px-5 py-2.5 rounded-lg"
        >
          {unpaidFinal ? 'Try again' : 'Buy again'}
        </Link>
        )}
        <Link to={shopPath} className="inline-flex items-center justify-center text-xs font-semibold px-5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
          Buy for another number
        </Link>
        <Link to={ordersPath} className="inline-flex items-center justify-center text-xs font-semibold px-5 py-2.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800">
          {guest ? 'Track orders' : 'All orders'}
        </Link>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="px-4 sm:px-6 lg:px-8 py-8 flex-1">
      <div className="max-w-xl mx-auto bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs p-6 sm:p-8">
        {children}
      </div>
    </main>
  );
}

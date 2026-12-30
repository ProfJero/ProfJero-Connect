import { useState, type FormEvent } from 'react';
import { usePaged } from '../../lib/usePaged';
import { TablePager } from '../../components/ui/TablePager';
import { promoText } from '../../lib/promoText';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, GraduationCap, Inbox, Loader2, Search } from 'lucide-react';
import { PageHeader } from '../../components/ui/PageHeader';
import { Badge } from '../../components/ui/Badge';
import { inputClass } from '../../components/ui/buttons';
import { api, errorMessage } from '../../lib/api';
import { useApi } from '../../lib/useApi';
import { formatDateTime, formatGhs } from '../../lib/format';
import { checkerStatus, type CustomerCheckerOrder } from '../../lib/checkers';
import { cn } from '../../lib/utils';
import { displayPhone } from './BuyCheckerPage';

/**
 * Dashboard → Results checkers → My checkers. Every checker bought on this
 * account; each opens its order page with the serial and PIN. Checkers
 * bought before signing in can be found by order ID or phone number.
 */
export function MyCheckersPage() {
  const { data, loading, error, refresh } = useApi<{ orders: CustomerCheckerOrder[] }>('/customer/checkers/orders');
  const orders = data?.orders ?? [];
  const { pageRows, pager } = usePaged(orders, 'customer.myCheckers');
  const ready = orders.filter((o) => o.orderStatus === 'delivered');
  const spent = ready.reduce((sum, o) => sum + o.amountGhs, 0);

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 space-y-6 flex-1 max-w-7xl w-full mx-auto">
      <PageHeader
        icon={GraduationCap}
        title="My checkers"
        subtitle="Every results checker you've bought. Open one to see its serial and PIN."
        actions={
          <Link to="/services/checkers" className="inline-flex items-center gap-1.5 bg-[#1764e0] hover:bg-[#1257c7] text-white text-xs font-bold px-4 py-2.5 rounded-lg">
            <GraduationCap className="w-4 h-4" strokeWidth={2} /> Buy a checker
          </Link>
        }
      />

      {ready.length > 0 && (
        <div className="grid grid-cols-2 gap-4 max-w-md">
          <Stat label="Checkers ready" value={ready.reduce((n, o) => n + o.quantity, 0).toLocaleString()} />
          <Stat label="Spent on checkers" value={formatGhs(spent)} />
        </div>
      )}

      <section aria-labelledby="mine-h" className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
        <h2 id="mine-h" className="sr-only">Checkers on your account</h2>
        {error && !data ? (
          <div role="alert" className="p-6 text-sm text-slate-600 dark:text-slate-300">
            Couldn't load your checkers. {errorMessage(error)}{' '}
            <button type="button" onClick={refresh} className="font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Try again</button>
          </div>
        ) : loading && !data ? (
          <div className="p-10 flex justify-center" aria-busy="true"><Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" /></div>
        ) : orders.length === 0 ? (
          <div className="p-10 text-center">
            <Inbox className="w-10 h-10 mx-auto text-slate-400" strokeWidth={1.5} />
            <p className="mt-3 text-sm font-semibold text-slate-800 dark:text-slate-100">No checkers yet</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">BECE and WASSCE checkers you buy while signed in appear here.</p>
            <Link to="/services/checkers" className="mt-4 inline-block text-sm font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Buy a results checker</Link>
          </div>
        ) : (
          <>
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {pageRows.map((o) => <OrderRow key={o.id} order={o} />)}
            </ul>
            <TablePager pager={pager} label="checkers" />
          </>
        )}
      </section>

      <FindChecker />
    </main>
  );
}

function OrderRow({ order: o }: { order: CustomerCheckerOrder }) {
  const st = checkerStatus(o);
  return (
    <li>
      <Link to={`/services/checkers/orders/${encodeURIComponent(o.id)}`} className="flex items-center gap-3 px-4 sm:px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500">
        <span className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-blue-50 text-[#1764e0] dark:bg-blue-500/15 dark:text-blue-300 text-[11px] font-extrabold">{o.examName}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {o.examName} results checker{o.quantity > 1 ? ` × ${o.quantity}` : ''}
          </span>
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-mono" title={o.ref ? o.id : undefined}>{o.ref ?? displayPhone(o.phone)}</span>{o.ref && <> · <span className="font-mono">{displayPhone(o.phone)}</span></>} · {formatDateTime(o.createdAt)}
          </span>
        </span>
        <span className="hidden sm:block text-sm font-semibold text-slate-800 dark:text-slate-100 tabular-nums text-right">{formatGhs(o.amountGhs)}{o.promo && <span className="block text-[10px] font-medium text-emerald-800 dark:text-emerald-300">{promoText(o.promo)}</span>}</span>
        <Badge tone={st.tone} label={st.label} />
        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
      </Link>
    </li>
  );
}

/** For checkers bought before signing in (or on another phone). */
function FindChecker() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<CustomerCheckerOrder[] | null>(null);
  const [searched, setSearched] = useState('');

  const search = async (e: FormEvent) => {
    e.preventDefault();
    const term = q.trim();
    if (!term) {
      setError('Enter the order ID or the phone number you used.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.get<{ orders: CustomerCheckerOrder[] }>(`/public/checkers/track?q=${encodeURIComponent(term)}`, { fresh: true });
      if (term.toLowerCase().startsWith('pjk_') && res.orders.length === 1) {
        navigate(`/services/checkers/orders/${encodeURIComponent(res.orders[0].id)}`);
        return;
      }
      setResults(res.orders);
      setSearched(term);
    } catch (err) {
      setError(errorMessage(err));
      setResults(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="find-h" className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 max-w-2xl">
      <h2 id="find-h" className="text-sm font-bold text-slate-900 dark:text-slate-100">Bought one without signing in?</h2>
      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Find it with the order ID or the phone number you used.</p>
      <form onSubmit={search} className="mt-3 flex flex-col sm:flex-row gap-2">
        <label htmlFor="mine-q" className="sr-only">Order ID or phone number</label>
        <input id="mine-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. 024 123 4567 or pjk_…" autoComplete="off" spellCheck={false}
          className={cn(inputClass, 'flex-1 text-base sm:text-sm font-mono')} aria-describedby={error ? 'mine-q-error' : undefined} />
        <button type="submit" disabled={busy} className="inline-flex items-center justify-center gap-2 bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-bold px-5 py-2.5 rounded-lg disabled:opacity-60">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" strokeWidth={2.5} />} Find
        </button>
      </form>
      {error && <p id="mine-q-error" role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
      {results && (
        <div aria-live="polite" className="mt-3">
          {results.length === 0 ? (
            <p className="text-xs text-slate-600 dark:text-slate-300">No paid checkers found for {searched}.</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800 -mx-4 sm:-mx-5 border-t border-slate-100 dark:border-slate-800">
              {results.map((o) => <OrderRow key={o.id} order={o} />)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4">
      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">{value}</p>
    </div>
  );
}

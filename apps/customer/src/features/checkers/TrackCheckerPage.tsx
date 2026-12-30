import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronRight, GraduationCap, Inbox, KeyRound, Loader2, Search } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDateTime } from '../../lib/format';
import { Badge } from '../../components/ui/Badge';
import { inputClass } from '../../components/ui/buttons';
import { checkerStatus, saveCheckerKey, type CustomerCheckerOrder } from '../../lib/checkers';
import { cn } from '../../lib/utils';
import { useCheckerPaths } from '../../lib/checkerPaths';

/**
 * Find a results checker again: by order ID or the phone number used.
 * Results show the status only; the serial and PIN open on the order page
 * for the buyer (their device, the texted link, or their account).
 */
export function TrackCheckerPage() {
  const paths = useCheckerPaths();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<CustomerCheckerOrder[] | null>(null);
  const [searched, setSearched] = useState<string | null>(null);
  const [mine, setMine] = useState<CustomerCheckerOrder[] | null>(null);

  useEffect(() => {
    if (!isAuthenticated) return;
    api.get<{ orders: CustomerCheckerOrder[] }>('/customer/checkers/orders', { fresh: true }).then((r) => setMine(r.orders)).catch(() => setMine(null));
  }, [isAuthenticated]);

  const search = async (e?: FormEvent) => {
    e?.preventDefault();
    const term = q.trim();
    if (!term) {
      setError('Enter your order ID or the phone number you used.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.get<{ orders: CustomerCheckerOrder[] }>(`/public/checkers/track?q=${encodeURIComponent(term)}`, { fresh: true });
      if (term.toLowerCase().startsWith('pjk_') && res.orders.length === 1) {
        navigate(paths.order(res.orders[0].id));
        return;
      }
      setResults(res.orders);
      setSearched(term);
      setParams({ q: term }, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setResults(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-8 flex-1">
      <div className="max-w-2xl mx-auto space-y-5">
        <div className="text-center">
          <span className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center bg-blue-50 text-[#1764e0] dark:bg-blue-500/15 dark:text-blue-300">
            <GraduationCap className="w-7 h-7" strokeWidth={2} />
          </span>
          <h1 className="mt-4 text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">Find your results checker</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Enter your order ID, or the phone number you bought it with.</p>
        </div>

        <form onSubmit={search} className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5">
          <label htmlFor="chk-q" className="text-xs font-semibold text-slate-700 dark:text-slate-200">Order ID or phone number</label>
          <div className="mt-2 flex flex-col sm:flex-row gap-2">
            <input id="chk-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. 024 123 4567 or pjk_…" autoComplete="off" spellCheck={false}
              className={cn(inputClass, 'flex-1 py-3 text-base sm:text-sm font-mono')} aria-describedby={error ? 'chk-q-error' : undefined} />
            <button type="submit" disabled={busy} className="inline-flex items-center justify-center gap-2 bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-bold px-5 py-3 rounded-xl disabled:opacity-60">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" strokeWidth={2.5} />} Find
            </button>
          </div>
          {error && <p id="chk-q-error" role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
        </form>

        {results && (
          <section aria-live="polite" className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
            {results.length === 0 ? (
              <div className="p-8 text-center">
                <Inbox className="w-9 h-9 mx-auto text-slate-400" strokeWidth={1.5} />
                <p className="mt-2 text-sm font-semibold text-slate-800 dark:text-slate-100">No paid checkers found for {searched}</p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Check the number or order ID. Orders appear here once payment goes through.</p>
              </div>
            ) : <OrderList orders={results} />}
          </section>
        )}

        {mine && mine.length > 0 && (
          <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
            <h2 className="px-4 sm:px-5 pt-4 text-sm font-bold text-slate-900 dark:text-slate-100">Bought on your account</h2>
            <OrderList orders={mine} />
          </section>
        )}

        <FindOnThisDevice />

        <p className="text-center text-xs text-slate-500 dark:text-slate-400">
          Need one? <Link to={paths.buy} className="font-semibold text-[#1764e0] dark:text-blue-400 hover:underline">Buy a results checker</Link>
        </p>
      </div>
    </main>
  );
}

/** Order ID + phone opens the serial and PIN here (new phone, lost text). */
function FindOnThisDevice() {
  const paths = useCheckerPaths();
  const navigate = useNavigate();
  const [orderId, setOrderId] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!orderId.trim() || !phone.trim()) { setError('Enter both the order reference and the phone number.'); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ order: CustomerCheckerOrder; key: string }>('/public/checkers/find', { orderId: orderId.trim(), phone });
      saveCheckerKey(r.order.id, r.key);
      navigate(paths.order(r.order.id));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} aria-labelledby="find-pin-h" className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5">
      <h2 id="find-pin-h" className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-slate-100"><KeyRound className="w-4 h-4 text-[#1764e0] dark:text-blue-400" aria-hidden="true" /> Open your PIN on this phone</h2>
      <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">Lost the text, or on a new phone? Enter the order reference from your text or receipt (PJC-…, or pjk_… for older orders) and the phone number the checker was bought for.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="find-id" className="text-xs font-semibold text-slate-700 dark:text-slate-200">Order reference</label>
          <input id="find-id" value={orderId} onChange={(e) => setOrderId(e.target.value)} placeholder="e.g. PJC-2612-0001" autoComplete="off" spellCheck={false}
            className={cn(inputClass, 'mt-1 w-full py-3 text-base sm:text-sm font-mono')} />
        </div>
        <div>
          <label htmlFor="find-phone" className="text-xs font-semibold text-slate-700 dark:text-slate-200">Phone number</label>
          <input id="find-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="e.g. 024 123 4567" inputMode="tel" autoComplete="tel"
            className={cn(inputClass, 'mt-1 w-full py-3 text-base sm:text-sm font-mono')} />
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
      <button type="submit" disabled={busy} className="mt-3 w-full sm:w-auto inline-flex items-center justify-center gap-2 bg-[#1764e0] hover:bg-[#1257c7] text-white text-sm font-bold px-5 py-3 rounded-xl disabled:opacity-60">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" aria-hidden="true" />} Show my PIN
      </button>
    </form>
  );
}

function OrderList({ orders }: { orders: CustomerCheckerOrder[] }) {
  const paths = useCheckerPaths();
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {orders.map((o) => {
        const st = checkerStatus(o);
        return (
          <li key={o.id}>
            <Link to={paths.order(o.id)} className="flex items-center gap-3 px-4 sm:px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60">
              <span className="px-1.5 py-px rounded text-[10px] font-bold shrink-0 bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200">{o.examName}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{o.examName} results checker{o.quantity > 1 ? ` × ${o.quantity}` : ''}</span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">{o.ref && <><span className="font-mono" title={o.id}>{o.ref}</span> · </>}<span className="font-mono">{o.phone}</span> · {formatDateTime(o.createdAt)}</span>
              </span>
              <Badge tone={st.tone} label={st.label} />
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CreditCard,
  CheckCircle2,
  Clock,
  XCircle,
  Package,
  BarChart3,
  AlertCircle,
} from 'lucide-react';
import { PaymentMetricCard, type PaymentMetric } from '../../components/payments/PaymentMetricCard';
import { PaymentsFilterBar } from '../../components/payments/PaymentsFilterBar';
import { PaymentsTable } from '../../components/payments/PaymentsTable';
import { PaymentDetailsInspector } from '../../components/payments/PaymentDetailsInspector';
import { InitiatePaymentModal } from '../../components/payments/InitiatePaymentModal';
import { useNewParam } from '../../lib/useNewParam';
import { PaymentUrlModal } from '../../components/payments/PaymentUrlModal';
import { useApi } from '../../lib/useApi';
import { apiFetch, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ResolvePaymentsDialog, type CloseStatus } from '../../components/payments/ResolvePaymentsDialog';
import { PaymentStatusSchema } from '@profjero/shared';
import type {
  InitiatePaymentResponse,
  PaymentListResponse,
  PaymentStatus,
  ProjectListResponse,
} from '@profjero/shared';

const PAGE_SIZE = 15;

export function PaymentsPage() {
  const paymentsApi = useApi<PaymentListResponse>('/admin/payments');
  const projectsApi = useApi<ProjectListResponse>('/admin/projects');

  const [params] = useSearchParams();
  const initialStatus = PaymentStatusSchema.safeParse(params.get('status'));
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<PaymentStatus | 'all'>(initialStatus.success ? initialStatus.data : 'all');
  const { user } = useAuth();
  const canAct = ['super_admin', 'admin', 'finance'].includes(user?.role ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMsg, setBulkMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | 'all'>('all');
  const [page, setPage] = useState(1);
  const [selectedRef, setSelectedRef] = useState<string | null>(null);
  const [initiateOpen, setInitiateOpen] = useState(false);
  const [newRequested, dismissNew] = useNewParam();
  const [urlResponse, setUrlResponse] =
    useState<InitiatePaymentResponse | null>(null);

  const projects = useMemo(() => projectsApi.data?.projects ?? [], [projectsApi.data?.projects]);
  const allPayments = useMemo(() => paymentsApi.data?.payments ?? [], [paymentsApi.data?.payments]);
  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return allPayments.filter((p) => {
      if (status !== 'all' && p.status !== status) return false;
      if (projectId !== 'all' && p.projectId !== projectId) return false;
      if (!needle) return true;
      return (
        p.reference.toLowerCase().includes(needle) ||
        (p.customerEmail ?? '').toLowerCase().includes(needle)
      );
    });
  }, [allPayments, search, status, projectId]);

  // Drop selections that are no longer actionable (credited, closed by someone else, filtered out).
  useEffect(() => {
    setSelected((prev) => {
      const ok = new Set(allPayments.filter((p) => !p.walletCreditedAt && p.status !== 'success' && p.status !== 'refunded').map((p) => p.reference));
      const next = new Set([...prev].filter((r) => ok.has(r)));
      return next.size === prev.size ? prev : next;
    });
  }, [allPayments]);

  const runBulk = async (action: 'recheck' | CloseStatus, reason?: string) => {
    const references = [...selected].slice(0, 50);
    setBulkBusy(true);
    setBulkMsg(null);
    setCloseError(null);
    try {
      const res = await apiFetch<{
        results: Array<{ reference: string; ok: boolean; outcome?: string; error?: string }>;
        succeeded: number;
        failed: number;
      }>('/admin/payments/bulk', { method: 'POST', body: JSON.stringify({ action, references, ...(reason ? { reason } : {}) }) });
      const tally = (o: string) => res.results.filter((r) => r.ok && r.outcome === o).length;
      const parts =
        action === 'recheck'
          ? [
              tally('credited') && `${tally('credited')} paid and credited`,
              tally('failed') && `${tally('failed')} failed`,
              tally('abandoned') && `${tally('abandoned')} abandoned`,
              (tally('still_pending') + tally('not_found')) && `${tally('still_pending') + tally('not_found')} still unpaid (left pending)`,
            ].filter(Boolean)
          : [`${res.succeeded} marked ${action}`];
      const errors = res.results.filter((r) => !r.ok);
      setBulkMsg({
        tone: errors.length ? 'error' : 'ok',
        text: `${parts.join(' · ') || 'Nothing changed'}${errors.length ? ` · ${errors.length} not changed: ${errors[0].error}` : ''}`,
      });
      setCloseOpen(false);
      setSelected(new Set(errors.map((e) => e.reference)));
      paymentsApi.reload();
    } catch (err) {
      const text = err instanceof ApiError || err instanceof Error ? err.message : 'Bulk action failed.';
      if (action === 'recheck') setBulkMsg({ tone: 'error', text });
      else setCloseError(text);
    } finally {
      setBulkBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = filtered.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );

  // KPIs — global (not filter-scoped).
  const successful = allPayments.filter((p) => p.status === 'success');
  const totalCollected = successful.reduce((s, p) => s + p.amountPesewas, 0);
  const totalUnitsSold = successful.reduce((s, p) => s + p.units, 0);
  const pendingCount = allPayments.filter((p) => p.status === 'pending').length;
  const failedCount = allPayments.filter((p) => p.status === 'failed').length;
  const stalePending = allPayments.filter(
    (p) => p.status === 'pending' && Date.now() - new Date(p.createdAt).getTime() > 86400_000,
  );
  const avgValue =
    successful.length > 0 ? totalCollected / successful.length : 0;

  const metrics: PaymentMetric[] = [
    {
      label: 'Total Collected',
      value: `GHS ${(totalCollected / 100).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
      footnote: `${successful.length} successful`,
      icon: CreditCard,
      iconBg: 'bg-[#1976d2]',
    },
    {
      label: 'Successful',
      value: String(successful.length),
      footnote: `of ${allPayments.length} total`,
      icon: CheckCircle2,
      iconBg: 'bg-emerald-500',
    },
    {
      label: 'Pending',
      value: String(pendingCount),
      footnote: 'awaiting confirmation',
      icon: Clock,
      iconBg: 'bg-amber-500',
    },
    {
      label: 'Failed',
      value: String(failedCount),
      footnote: 'needs attention',
      icon: XCircle,
      iconBg: 'bg-rose-500',
    },
    {
      label: 'Units Sold',
      value: totalUnitsSold.toLocaleString(),
      footnote: 'from successful payments',
      icon: Package,
      iconBg: 'bg-emerald-500',
    },
    {
      label: 'Avg. Value',
      value: `GHS ${(avgValue / 100).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
      footnote: 'per successful payment',
      icon: BarChart3,
      iconBg: 'bg-sky-600',
    },
  ];

  const selectedPayment = selectedRef
    ? allPayments.find((p) => p.reference === selectedRef) ?? null
    : null;

  const hasFilters =
    search.length > 0 || status !== 'all' || projectId !== 'all';

  return (
    <main className="p-4 sm:p-6 lg:p-7 space-y-6 flex-1">
      <h1 className="sr-only">Payments</h1>
      {paymentsApi.error && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
          <div className="flex-1">
            <div className="font-medium">Could not load payments.</div>
            <div className="mt-0.5 opacity-80">{paymentsApi.error.message}</div>
          </div>
          <button
            onClick={() => paymentsApi.reload()}
            className="text-[11px] font-semibold underline shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
        {paymentsApi.loading && !paymentsApi.data
          ? Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-24 bg-white rounded-xl border border-slate-200/80 animate-pulse"
              />
            ))
          : metrics.map((m) => <PaymentMetricCard key={m.label} metric={m} />)}
      </section>

      {canAct && stalePending.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <Clock className="w-4 h-4 shrink-0" strokeWidth={2} />
          <div className="flex-1 min-w-[200px]">
            <span className="font-semibold">{stalePending.length} top-up{stalePending.length === 1 ? '' : 's'} pending for over 24 hours.</span>{' '}
            Re-check them with Paystack: paid ones are credited, the rest you can close as expired. The 6-hourly
            check also does this automatically.
          </div>
          <button
            type="button"
            onClick={() => {
              setStatus('pending');
              setPage(1);
              setSelected(new Set(stalePending.slice(0, 50).map((p) => p.reference)));
            }}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
          >
            Select them
          </button>
        </div>
      )}

      {bulkMsg && (
        <div
          role="status"
          className={`p-3 rounded-lg border text-xs ${bulkMsg.tone === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-800'}`}
        >
          {bulkMsg.text}
        </div>
      )}

      <section className="flex flex-col xl:flex-row gap-6 items-start">
        <div className="flex-1 w-full min-w-0 bg-white border border-slate-200/90 rounded-xl overflow-hidden flex flex-col">
          <PaymentsFilterBar
            search={search}
            onSearchChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            status={status}
            onStatusChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
            projectId={projectId}
            onProjectChange={(v) => {
              setProjectId(v);
              setPage(1);
            }}
            projects={projects}
            onClear={() => {
              setSearch('');
              setStatus('all');
              setProjectId('all');
              setPage(1);
            }}
            onInitiate={() => setInitiateOpen(true)}
          />

          {canAct && selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 bg-blue-50 border-b border-blue-100 text-xs text-slate-900">
              <span className="font-semibold">{selected.size} selected</span>
              {selected.size > 50 && <span className="text-slate-700">(first 50 are processed)</span>}
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => runBulk('recheck')}
                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold disabled:opacity-50"
              >
                {bulkBusy && !closeOpen ? 'Checking…' : 'Re-check with Paystack'}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => {
                  setCloseError(null);
                  setCloseOpen(true);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold disabled:opacity-50"
              >
                Mark as…
              </button>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="ml-auto text-slate-700 underline"
              >
                Clear selection
              </button>
            </div>
          )}

          <PaymentsTable
            {...(canAct
              ? {
                  selected,
                  onToggle: (r: string) =>
                    setSelected((prev) => {
                      const next = new Set(prev);
                      if (next.has(r)) next.delete(r);
                      else next.add(r);
                      return next;
                    }),
                  onToggleAll: (refs: string[], on: boolean) =>
                    setSelected((prev) => {
                      const next = new Set(prev);
                      for (const r of refs) {
                        if (on) next.add(r);
                        else next.delete(r);
                      }
                      return next;
                    }),
                }
              : {})}
            payments={paginated}
            projectNames={projectNames}
            selectedReference={selectedRef}
            onSelect={setSelectedRef}
            total={hasFilters ? filtered.length : allPayments.length}
            page={safePage}
            pageSize={PAGE_SIZE}
            totalPages={totalPages}
            onPageChange={setPage}
          />
        </div>

        <PaymentDetailsInspector
          payment={selectedPayment}
          projectName={
            selectedPayment
              ? projectNames.get(selectedPayment.projectId) ?? '—'
              : ''
          }
          onClose={() => setSelectedRef(null)}
          onChanged={() => paymentsApi.reload()}
        />
      </section>

      <InitiatePaymentModal
        open={initiateOpen || newRequested}
        projects={projects}
        onClose={() => {
          setInitiateOpen(false);
          dismissNew();
        }}
        onInitiated={(resp) => {
          setInitiateOpen(false);
          dismissNew();
          setUrlResponse(resp);
          paymentsApi.reload();
        }}
      />

      <ResolvePaymentsDialog
        open={closeOpen}
        count={Math.min(selected.size, 50)}
        busy={bulkBusy}
        error={closeError}
        onClose={() => setCloseOpen(false)}
        onConfirm={(st, reason) => runBulk(st, reason)}
      />

      <PaymentUrlModal
        open={urlResponse !== null}
        response={urlResponse}
        onClose={() => setUrlResponse(null)}
      />
    </main>
  );
}
import { useNavigate } from 'react-router-dom';
import { TablePager } from '../ui/TablePager';
import type { PagerState } from '../../lib/usePaged';
import { TableScroll } from '../ui/TableScroll';
import { cn } from '../../lib/utils';
import { splitDateTime } from '../../lib/datetime';
import type { Payment } from '@profjero/shared';
import { PAYMENT_STATUS_LABELS, PAYMENT_STATUS_STYLES, isResolvable } from './paymentStatus';

const STATUS_STYLES = PAYMENT_STATUS_STYLES;
const STATUS_LABELS = PAYMENT_STATUS_LABELS;

const AVATAR_COLORS = [
  'bg-blue-600',
  'bg-sky-600',
  'bg-amber-500',
  'bg-emerald-700',
  'bg-purple-600',
  'bg-indigo-600',
];

function avatarColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function formatGhs(pesewas: number): string {
  return `GHS ${(pesewas / 100).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function shortRef(ref: string): string {
  return ref.length > 20 ? `${ref.slice(0, 10)}…${ref.slice(-6)}` : ref;
}

interface Props {
  payments: Payment[];
  projectNames: Map<string, string>;
  selectedReference: string | null;
  onSelect: (reference: string) => void;
  total: number;
  pager: PagerState;
  /** Row selection for bulk actions; omitted for read-only roles. */
  selected?: Set<string>;
  onToggle?: (reference: string) => void;
  onToggleAll?: (references: string[], on: boolean) => void;
}

export function PaymentsTable({
  payments,
  projectNames,
  selectedReference,
  onSelect,
  total,
  pager,
  selected,
  onToggle,
  onToggleAll,
}: Props) {
  const selectable = selected !== undefined && onToggle !== undefined;
  const pageSelectable = payments.filter(isResolvable).map((p) => p.reference);
  const allOnPage = pageSelectable.length > 0 && pageSelectable.every((r) => selected?.has(r));
  const navigate = useNavigate();
  const page = pager.page;
  const pageSize = pager.pageSize;

  return (
    <div
      className="bg-white border border-slate-200/90 rounded-xl overflow-hidden flex flex-col"
      data-purpose="payments-table"
    >
      <TableScroll>
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50/70 border-b border-slate-200/70 text-slate-500 font-semibold">
            <tr>
              {selectable && (
                <th className="py-3 pl-3 w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all unpaid payments on this page"
                    checked={allOnPage}
                    disabled={pageSelectable.length === 0}
                    onChange={(e) => onToggleAll?.(pageSelectable, e.target.checked)}
                  />
                </th>
              )}
              <th className="py-3 px-3 w-8 text-center">#</th>
              <th className="py-3 px-3 whitespace-nowrap">Reference</th>
              <th className="py-3 px-3 whitespace-nowrap">Date</th>
              <th className="py-3 px-3 whitespace-nowrap">Project</th>
              <th className="py-3 px-3 whitespace-nowrap">Customer</th>
              <th className="py-3 px-3 text-right whitespace-nowrap">Units</th>
              <th className="py-3 px-3 text-right whitespace-nowrap">Amount</th>
              <th className="py-3 px-3 whitespace-nowrap">Status</th>
              <th className="py-3 px-3 text-center whitespace-nowrap">Credited</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {payments.length === 0 && (
              <tr>
                <td colSpan={selectable ? 10 : 9} className="py-12 text-center text-slate-500 text-sm">
                  {total === 0 ? 'No payments yet.' : 'No payments match your filters.'}
                </td>
              </tr>
            )}
            {payments.map((p, idx) => {
              const { date, time } = splitDateTime(p.createdAt);
              const isSelected = p.reference === selectedReference;
              const projectName = projectNames.get(p.projectId) ?? '—';
              const rowNumber = (page - 1) * pageSize + idx + 1;

              return (
                <tr
                  key={p.reference}
                  onClick={() => onSelect(p.reference)}
                  className={cn(
                    'transition-colors cursor-pointer',
                    isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/70',
                  )}
                >
                  {selectable && (
                    <td className="py-3 pl-3" onClick={(e) => e.stopPropagation()}>
                      {isResolvable(p) && (
                        <input
                          type="checkbox"
                          aria-label={`Select payment ${p.reference}`}
                          checked={selected!.has(p.reference)}
                          onChange={() => onToggle!(p.reference)}
                        />
                      )}
                    </td>
                  )}
                  <td className="py-3 px-3 text-center text-slate-500 font-medium">
                    {rowNumber}
                  </td>
                  <td
                    className="py-3 px-3 font-mono text-[11px] text-slate-700 whitespace-nowrap"
                    title={p.reference}
                  >
                    {p.ref ?? shortRef(p.reference)}
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <div className="font-medium text-slate-800">{date}</div>
                    <div className="text-[11px] text-slate-500">{time}</div>
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/projects/${p.projectId}`);
                      }}
                      className="flex items-center gap-1.5 hover:underline"
                    >
                      <span
                        className={cn(
                          'w-5 h-5 rounded-full text-white font-bold text-[10px] flex items-center justify-center',
                          avatarColor(p.projectId),
                        )}
                      >
                        {projectName.charAt(0).toUpperCase()}
                      </span>
                      <span className="font-medium text-slate-800">
                        {projectName}
                      </span>
                    </button>
                  </td>
                  <td className="py-3 px-3 text-slate-600 whitespace-nowrap max-w-[180px] truncate">
                    {p.customerEmail ?? '—'}
                  </td>
                  <td className="py-3 px-3 text-right font-semibold text-slate-800 whitespace-nowrap">
                    {p.units.toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right font-semibold text-slate-900 whitespace-nowrap">
                    {formatGhs(p.amountPesewas)}
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span
                      className={cn(
                        'inline-block px-2 py-0.5 rounded-full text-[10px] font-medium border',
                        STATUS_STYLES[p.status],
                      )}
                    >
                      {STATUS_LABELS[p.status]}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-center whitespace-nowrap">
                    {p.walletCreditedAt ? (
                      <span className="text-emerald-700 font-semibold">Yes</span>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>

      <TablePager pager={pager} label="payments" />
    </div>
  );
}
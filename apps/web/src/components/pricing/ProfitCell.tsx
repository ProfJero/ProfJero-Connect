import { cn } from '../../lib/utils';
import { marginPercent, profitPerUnit, type SmsEconomics } from '../../lib/smsEconomics';

/** Profit per unit for a rate; red when the price is at or below cost. */
export function ProfitCell({ rateGhs, economics, className }: { rateGhs: number; economics: SmsEconomics | null; className?: string }) {
  const profit = profitPerUnit(rateGhs, economics);
  if (profit === null) return <td className={cn('text-slate-500', className)}>—</td>;
  const loss = profit <= 0;
  const margin = marginPercent(rateGhs, profit);
  return (
    <td className={cn('whitespace-nowrap font-mono text-[11px]', loss ? 'text-rose-700 font-semibold' : 'text-emerald-700', className)}>
      {profit < 0 ? '−' : ''}GHS {Math.abs(profit).toFixed(4)}
      {margin !== null && <span className={cn('ml-1 font-sans', loss ? 'text-rose-700' : 'text-slate-500')}>({margin.toFixed(1)}%)</span>}
      {loss && <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-rose-100 border border-rose-200 text-[10px] font-sans font-bold text-rose-800">Below cost</span>}
    </td>
  );
}

/** One line explaining how profit per unit is worked out. */
export function ProfitNote({ economics }: { economics: SmsEconomics | null }) {
  if (!economics) return null;
  if (economics.costPerUnitGhs === null) {
    return (
      <p className="mt-3 text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
        Set the provider's cost per unit (Providers → SMS provider → Cost per unit) to see profit per unit.
      </p>
    );
  }
  return (
    <p className="mt-3 text-[11px] text-slate-600">
      Profit per unit = rate + {economics.serviceChargePercent}% service charge, less the {economics.gatewayFeePercent}% Paystack fee,
      less the provider cost of GHS {economics.costPerUnitGhs.toFixed(4)}. Rows in <span className="font-semibold text-rose-700">red</span> lose money.
    </p>
  );
}

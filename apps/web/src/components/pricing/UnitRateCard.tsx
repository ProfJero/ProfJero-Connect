import { useMemo, useState } from 'react';
import { Pencil, TrendingUp } from 'lucide-react';
import { buildSmsTiers, quoteSmsByAmount } from '@profjero/shared/sms-tiers';
import { Card } from '../ui/Card';
import { ProfitCell, ProfitNote } from './ProfitCell';
import { profitPerUnit, type SmsEconomics } from '../../lib/smsEconomics';
import { cn } from '../../lib/utils';
import type { Package, PricingSettings } from '@profjero/shared';

interface Props {
  settings: PricingSettings;
  packages: Package[];
  onEdit: () => void;
  /** null = not allowed to see costs (or still loading). */
  economics?: SmsEconomics | null;
}

const ghs = (n: number) => `GHS ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Custom-amount pricing: the tiers in force (manual tiers + package rates),
 * exactly as the server prices a checkout, with a calculator to try amounts.
 */
export function UnitRateCard({ settings, packages, onEdit, economics = null }: Props) {
  const tiers = useMemo(() => buildSmsTiers(settings, packages), [settings, packages]);
  const [tryAmount, setTryAmount] = useState('150');
  const quote = tryAmount.trim() ? quoteSmsByAmount(settings, tiers, Number(tryAmount)) : null;
  const firstStart = tiers[0]?.minAmountGhs ?? null;
  const gap = firstStart !== null && firstStart > settings.minCustomAmountGhs;

  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
            <TrendingUp className="w-5 h-5" strokeWidth={2} />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Custom amount pricing</h2>
            <p className="text-[11px] text-slate-600 mt-0.5">
              What a customer gets when they type their own amount. Units = amount ÷ rate, rounded down.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onEdit}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[11px] font-semibold transition shrink-0"
        >
          <Pencil className="w-3 h-3" strokeWidth={2.5} />
          Edit tiers
        </button>
      </div>

      {tiers.length === 0 ? (
        <p className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
          No tiers: customers can only buy packages.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left" aria-label="Custom amount tiers">
            <thead className="text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2 pr-3 font-semibold">Amount</th>
                <th className="py-2 pr-3 font-semibold">Rate / unit</th>
                <th className="py-2 pr-3 font-semibold">Tier</th>
                {economics && <th className="py-2 font-semibold">Profit / unit</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {tiers.map((t, i) => (
                <tr key={t.minAmountPesewas} className={cn((profitPerUnit(t.rateGhs, economics) ?? 1) <= 0 && 'bg-rose-50')}>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {i + 1 < tiers.length
                      ? `${ghs(t.minAmountGhs)} – ${ghs(tiers[i + 1].minAmountGhs - 0.01)}`
                      : `${ghs(t.minAmountGhs)} and above`}
                  </td>
                  <td className="py-2 pr-3 font-semibold whitespace-nowrap">GHS {t.rateGhs.toFixed(4)}</td>
                  <td className="py-2 pr-3">
                    {t.label}
                    {t.source === 'package' && <span className="ml-1.5 text-[10px] text-slate-500">(from package)</span>}
                  </td>
                  {economics && <ProfitCell rateGhs={t.rateGhs} economics={economics} className="py-2" />}
                </tr>
              ))}
            </tbody>
          </table>
          <ProfitNote economics={economics} />
        </div>
      )}
      {gap && (
        <p className="mt-2 text-[11px] text-amber-800">
          Amounts from {ghs(settings.minCustomAmountGhs)} up to {ghs(firstStart! - 0.01)} have no tier and will be refused. Add a tier
          starting at 0.
        </p>
      )}

      <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
        <Stat label="Minimum custom amount" value={ghs(settings.minCustomAmountGhs)} />
        <Stat label="Maximum custom amount" value={settings.maxCustomAmountGhs !== null ? ghs(settings.maxCustomAmountGhs) : 'No limit'} />
        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
          <label htmlFor="try-amount" className="text-[10px] text-slate-600 font-medium">Try an amount (GHS)</label>
          <input
            id="try-amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            value={tryAmount}
            onChange={(e) => setTryAmount(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1 text-sm text-slate-900"
          />
          <p className="mt-1 text-[11px] text-slate-800" aria-live="polite">
            {!quote ? '—' : quote.ok ? `${quote.units.toLocaleString()} units · GHS ${quote.tier.rateGhs.toFixed(4)} · ${quote.tier.label}` : quote.error}
          </p>
        </div>
      </div>

      <div className="mt-4 pt-4 border-t border-slate-100 flex items-center gap-2">
        <span className={`inline-block w-2 h-2 rounded-full ${settings.active ? 'bg-emerald-500' : 'bg-slate-400'}`} />
        <span className="text-[11px] text-slate-700">
          {settings.active ? 'Visible to customers and on the public pricing page' : 'Hidden from customers and the public pricing page'}
        </span>
      </div>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
      <div className="text-[10px] text-slate-600 font-medium">{label}</div>
      <div className="text-sm font-bold text-slate-900 mt-0.5">{value}</div>
    </div>
  );
}

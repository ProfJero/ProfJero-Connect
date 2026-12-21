/**
 * Custom-amount SMS pricing ("tiered effective rates"). One source of truth
 * for the API (which enforces it), the customer top-up screen and the
 * public pricing page.
 *
 *  - Manual tiers (admin → Pricing): e.g. below GH₵10 → 0.06/unit,
 *    GH₵10–19.99 → 0.05/unit.
 *  - Package tiers (optional): from each active package's price upwards,
 *    that package's rate. GH₵150 → Growth (100 / 2,750 units).
 *  - The tier for an amount is the one with the highest starting amount
 *    that is ≤ the amount. Units = floor(amount / rate).
 *
 * Integer maths only: a tier's rate is the fraction num/den pesewas per
 * unit, so package rates (e.g. 50/1300) are exact and GH₵50 buys exactly
 * the Basic package's 1,300 units.
 */

export interface CustomTierConfig {
  /** Starts at this amount (GHS, inclusive). */
  minAmountGhs: number;
  /** GHS per unit, up to 4 decimals. */
  rateGhs: number;
  label: string;
}

export interface SmsTierSettings {
  customTiers: CustomTierConfig[];
  /** From each active package's price upwards, use that package's rate. */
  usePackageRates: boolean;
  minCustomAmountGhs: number;
  maxCustomAmountGhs: number | null;
}

export const DEFAULT_SMS_TIER_SETTINGS: SmsTierSettings = {
  customTiers: [
    { minAmountGhs: 0, rateGhs: 0.06, label: 'Small top-up' },
    { minAmountGhs: 10, rateGhs: 0.05, label: 'Medium top-up' },
  ],
  usePackageRates: true,
  minCustomAmountGhs: 1,
  maxCustomAmountGhs: 50_000,
};

export interface TierPackage {
  id: string;
  name: string;
  units: number;
  priceGhs: number;
  active: boolean;
}

export interface EffectiveTier {
  label: string;
  /** "custom" (manual) or the package whose rate applies. */
  source: 'custom' | 'package';
  packageId: string | null;
  minAmountPesewas: number;
  minAmountGhs: number;
  /** Rate as an exact fraction: num/den pesewas per unit. */
  num: number;
  den: number;
  /** GHS per unit, for display (rounded to 4 places). */
  rateGhs: number;
}

const toPesewas = (ghs: number) => Math.round(ghs * 100);

/** Tiers sorted by starting amount (ascending). Later sources win ties: packages over manual tiers. */
export function buildSmsTiers(settings: SmsTierSettings, packages: TierPackage[]): EffectiveTier[] {
  const tiers: EffectiveTier[] = [];
  for (const t of settings.customTiers) {
    if (!(t.rateGhs > 0)) continue;
    // rateGhs → micro-GHS per unit; pesewas per unit = micro / 10,000.
    tiers.push({
      label: t.label,
      source: 'custom',
      packageId: null,
      minAmountPesewas: toPesewas(t.minAmountGhs),
      minAmountGhs: t.minAmountGhs,
      num: Math.round(t.rateGhs * 1_000_000),
      den: 10_000,
      rateGhs: Math.round(t.rateGhs * 10_000) / 10_000,
    });
  }
  if (settings.usePackageRates) {
    for (const p of packages) {
      if (!p.active || p.units <= 0 || p.priceGhs <= 0) continue;
      tiers.push({
        label: `${p.name} rate`,
        source: 'package',
        packageId: p.id,
        minAmountPesewas: toPesewas(p.priceGhs),
        minAmountGhs: p.priceGhs,
        num: toPesewas(p.priceGhs),
        den: p.units,
        rateGhs: Math.round((p.priceGhs / p.units) * 10_000) / 10_000,
      });
    }
  }
  // Same starting amount: keep the cheaper rate.
  const byMin = new Map<number, EffectiveTier>();
  for (const t of tiers) {
    const prev = byMin.get(t.minAmountPesewas);
    if (!prev || t.num * prev.den < prev.num * t.den) byMin.set(t.minAmountPesewas, t);
  }
  return [...byMin.values()].sort((a, b) => a.minAmountPesewas - b.minAmountPesewas);
}

export type SmsQuote =
  | { ok: true; amountPesewas: number; amountGhs: number; units: number; tier: EffectiveTier }
  | { ok: false; error: string };

const ghs = (p: number) => `GH₵${(p / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function tierFor(tiers: EffectiveTier[], amountPesewas: number): EffectiveTier | null {
  let found: EffectiveTier | null = null;
  for (const t of tiers) if (t.minAmountPesewas <= amountPesewas) found = t;
  return found;
}

function checkRange(settings: SmsTierSettings, amountPesewas: number): string | null {
  const min = toPesewas(settings.minCustomAmountGhs);
  if (amountPesewas < min) return `The minimum custom amount is ${ghs(min)}.`;
  if (settings.maxCustomAmountGhs !== null && amountPesewas > toPesewas(settings.maxCustomAmountGhs)) {
    return `The maximum custom amount is ${ghs(toPesewas(settings.maxCustomAmountGhs))}. Choose a package or contact support.`;
  }
  return null;
}

/** Customer enters an amount: how many units it buys. */
export function quoteSmsByAmount(settings: SmsTierSettings, tiers: EffectiveTier[], amountGhs: number): SmsQuote {
  if (!Number.isFinite(amountGhs) || amountGhs <= 0) return { ok: false, error: 'Enter an amount.' };
  if (Math.abs(amountGhs * 100 - Math.round(amountGhs * 100)) > 1e-6) return { ok: false, error: 'Use at most 2 decimal places.' };
  const amountPesewas = Math.round(amountGhs * 100);
  const range = checkRange(settings, amountPesewas);
  if (range) return { ok: false, error: range };
  const tier = tierFor(tiers, amountPesewas);
  if (!tier) return { ok: false, error: 'Custom amounts are not available right now. Please choose a package.' };
  const units = Math.floor((amountPesewas * tier.den) / tier.num);
  if (units < 1) return { ok: false, error: 'This amount is too small for one unit.' };
  return { ok: true, amountPesewas, amountGhs: amountPesewas / 100, units, tier };
}

/**
 * API caller asks for a number of units: the cheapest amount that buys at
 * least that many under the tier rules. Units credited are what that
 * amount buys (floor(amount / rate)), so a price that lands on a tier's
 * starting amount can give a few more units than asked, never fewer.
 */
export function quoteSmsByUnits(settings: SmsTierSettings, tiers: EffectiveTier[], units: number): SmsQuote {
  if (!Number.isInteger(units) || units < 1) return { ok: false, error: 'Units must be a whole number of at least 1.' };
  let best: { amountPesewas: number; tier: EffectiveTier } | null = null;
  for (const t of tiers) {
    const amountPesewas = Math.max(Math.ceil((units * t.num) / t.den), t.minAmountPesewas, toPesewas(settings.minCustomAmountGhs));
    // The amount must actually be priced at this tier's rate.
    if (tierFor(tiers, amountPesewas) !== t) continue;
    if (!best || amountPesewas < best.amountPesewas) best = { amountPesewas, tier: t };
  }
  if (!best) return { ok: false, error: 'Custom amounts are not available right now. Please choose a package.' };
  const range = checkRange(settings, best.amountPesewas);
  if (range) return { ok: false, error: range };
  const credited = Math.floor((best.amountPesewas * best.tier.den) / best.tier.num);
  return { ok: true, amountPesewas: best.amountPesewas, amountGhs: best.amountPesewas / 100, units: credited, tier: best.tier };
}

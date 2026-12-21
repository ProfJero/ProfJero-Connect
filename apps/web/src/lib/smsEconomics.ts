/** Fees and provider cost behind one SMS unit (admin → Pricing). */
export interface SmsEconomics {
  costPerUnitGhs: number | null;
  gatewayFeePercent: number;
  serviceChargePercent: number;
}

/**
 * Profit on one unit sold at `rateGhs`: the customer pays the rate plus the
 * service charge at the payment page, the gateway keeps its fee on that
 * total, and the provider charges its cost per unit. null when the
 * provider cost isn't set.
 */
export function profitPerUnit(rateGhs: number, e: SmsEconomics | null): number | null {
  if (!e || e.costPerUnitGhs === null) return null;
  const received = rateGhs * (1 + e.serviceChargePercent / 100) * (1 - e.gatewayFeePercent / 100);
  return received - e.costPerUnitGhs;
}

/** Profit as a share of the customer's price (rate). */
export function marginPercent(rateGhs: number, profit: number | null): number | null {
  if (profit === null || rateGhs <= 0) return null;
  return (profit / rateGhs) * 100;
}

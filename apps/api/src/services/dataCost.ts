import type { DataOrder, DataProviderId, FeeModel } from '@profjero/shared';

/**
 * What a data order costs us at the provider: the actual charge once known,
 * else the expected cost at the provider it was sent to, else (orders from
 * before routing, or never sent) the bundle's cost at the time of the order.
 */
export function orderCostGhs(o: Pick<DataOrder, 'actualCostGhs' | 'routedCostGhs' | 'providerCostGhs'>): number {
  return Number(o.actualCostGhs ?? o.routedCostGhs ?? o.providerCostGhs ?? 0);
}

interface FeeSettings {
  payments: { gatewayFeePercent: number; providerDepositFeePercent: number; serviceChargePercent: number };
  dataRouting: { providers: Record<string, { depositFeePercent?: number | null }> };
}

/** Fee model for one provider: its own top-up fee when set, else the general one. */
export function feesFor(settings: FeeSettings, provider: DataProviderId | string | null | undefined): FeeModel {
  const own = provider ? settings.dataRouting.providers[provider]?.depositFeePercent : null;
  return {
    gatewayFeePercent: settings.payments.gatewayFeePercent,
    serviceChargePercent: settings.payments.serviceChargePercent,
    providerDepositFeePercent: own ?? settings.payments.providerDepositFeePercent,
  };
}

/** The provider an order was (last) sent to; orders from before routing went to EliteDataGH. */
export function orderProvider(o: Pick<DataOrder, 'provider'>): DataProviderId {
  return (o.provider ?? 'elitedata') as DataProviderId;
}

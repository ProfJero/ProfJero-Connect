import type { DataProviderId } from '@profjero/shared';
import { dataplug } from './dataplug';
import { elitedataAdapter } from './elitedata';
import { ordermart } from './ordermart';
import type { DataProviderAdapter } from './types';

export const DATA_PROVIDERS: Record<DataProviderId, DataProviderAdapter> = {
  elitedata: elitedataAdapter,
  ordermart,
  dataplug,
};

export function adapterFor(id: DataProviderId | undefined | null): DataProviderAdapter {
  return DATA_PROVIDERS[id ?? 'elitedata'] ?? elitedataAdapter;
}

export * from './types';

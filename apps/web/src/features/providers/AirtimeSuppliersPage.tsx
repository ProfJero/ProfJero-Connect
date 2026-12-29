import { Smartphone } from 'lucide-react';
import { ProviderHeader, ProvidersLayout } from './ProviderShell';

/** Admin → Providers → Airtime: a service of its own, not live yet. */
export function AirtimeSuppliersPage() {
  return (
    <ProvidersLayout>
      <div className="grid gap-4 lg:grid-cols-2">
        <article className="bg-fuchsia-50/60 rounded-xl border border-dashed border-fuchsia-300 p-4 space-y-3">
          <ProviderHeader id="airtime" name="Airtime" subtitle="MTN, Telecel and AirtelTigo top-ups" pills={[{ label: 'Coming soon', tone: 'off' }]} />
          <p className="flex items-start gap-2 text-xs text-slate-700">
            <Smartphone className="w-4 h-4 shrink-0 mt-px text-fuchsia-700" aria-hidden="true" />
            iDataGH also sells airtime. When it goes live, its supplier card appears here with the same wallet, low-balance alert and webhook rows as the other providers.
          </p>
        </article>
      </div>
    </ProvidersLayout>
  );
}

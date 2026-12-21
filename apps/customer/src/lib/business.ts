import { useEffect, useState } from 'react';
import { BUSINESS_DEFAULTS, type BusinessDetails } from '@profjero/shared/business';
const API_URL: string = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

let cached: BusinessDetails | null = null;
let pending: Promise<BusinessDetails> | null = null;

function load(): Promise<BusinessDetails> {
  if (cached) return Promise.resolve(cached);
  if (!pending) {
    pending = fetch(`${API_URL}/public/business`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { business?: BusinessDetails } | null) => (cached = d?.business ?? BUSINESS_DEFAULTS))
      .catch(() => BUSINESS_DEFAULTS)
      .finally(() => (pending = null));
  }
  return pending;
}

/** Who runs the platform (Settings → General), for the footer. Defaults until loaded. */
export function useBusiness(): BusinessDetails {
  const [b, setB] = useState<BusinessDetails>(cached ?? BUSINESS_DEFAULTS);
  useEffect(() => {
    let live = true;
    void load().then((v) => live && setB(v));
    return () => {
      live = false;
    };
  }, []);
  return b;
}

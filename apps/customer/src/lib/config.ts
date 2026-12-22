/**
 * Public runtime config for the customer app (all optional).
 * Set in apps/customer/.env — see .env.example.
 */

/** Where "Contact support" goes. Unset → the support card links to Settings. */
export const SUPPORT_EMAIL: string | null = import.meta.env.VITE_SUPPORT_EMAIL || null;

/**
 * Base URL developers use for the HTTP API (shown on the API page and the
 * developer docs). One setting: VITE_PUBLIC_API_URL, e.g.
 * https://profjeroconnect.pages.dev/api. Falls back to the API Worker's own
 * address, which always keeps working.
 */
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i;
const configuredPublicApi = (import.meta.env.VITE_PUBLIC_API_URL || import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
/** A local address is only ever shown when the page itself runs locally. */
export const PUBLIC_API_URL: string =
  LOCAL.test(configuredPublicApi) && typeof window !== 'undefined' && !LOCAL.test(window.location.origin)
    ? `${window.location.origin}/api`
    : configuredPublicApi;

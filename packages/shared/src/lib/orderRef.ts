/**
 * Short, readable order references: PJD-2612-0001.
 * PJD data bundles · PJC results checkers · PJS SMS top-ups · PJA airtime.
 * YYMM is the month (Ghana time, which is UTC) and the number restarts each
 * month. The long ID (pjd_…, pjk_…, pjc_…) stays the real key everywhere
 * (database, Paystack, providers); the reference is what people see.
 *
 * A reference is easy to guess, so it never unlocks anything by itself:
 * private pages still need the phone number or the private link.
 */
export const ORDER_REF_PREFIXES = { data: 'PJD', checker: 'PJC', topup: 'PJS', airtime: 'PJA' } as const;
export type OrderRefKind = keyof typeof ORDER_REF_PREFIXES;

const REF_RE = /^PJ[DCSA]-\d{4}-\d{4,}$/;

/** YYMM for a date, in Ghana time (UTC+0). */
export function orderRefMonth(at: Date = new Date()): string {
  return `${String(at.getUTCFullYear()).slice(2)}${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function formatOrderRef(kind: OrderRefKind, month: string, n: number): string {
  return `${ORDER_REF_PREFIXES[kind]}-${month}-${String(n).padStart(4, '0')}`;
}

/**
 * A typed reference in its stored form, or null if it isn't one. Accepts
 * lower case, spaces and missing dashes ("pjd 2612 0001", "PJD26120001").
 */
export function parseOrderRef(input: string): string | null {
  const s = input.trim().toUpperCase().replace(/[\s_]+/g, '-');
  if (REF_RE.test(s)) return s;
  const m = /^(PJ[DCSA])-?(\d{4})-?(\d{4,})$/.exec(s.replace(/-+/g, '-'));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** What to show for an order: its short reference, or the long ID for older orders. */
export function displayOrderRef(o: { id: string; ref?: string | null }): string {
  return o.ref || o.id;
}

/** For admin alerts: "PJD-2612-0001 (pjd_…)", so a provider's support can still be given the long ID. */
export function adminOrderLabel(o: { id: string; ref?: string | null }): string {
  return o.ref ? `${o.ref} (${o.id})` : o.id;
}

/**
 * A phone number partly hidden for public pages: 055****207. Accepts
 * 233XXXXXXXXX, +233…, or 0XXXXXXXXX; anything else is fully hidden.
 */
export function maskPhone(input: string): string {
  const d = input.replace(/\D/g, '');
  const local = d.startsWith('233') && d.length === 12 ? `0${d.slice(3)}` : d;
  if (local.length !== 10) return '**********';
  return `${local.slice(0, 3)}****${local.slice(7)}`;
}

/**
 * In-page checkout. The payment gateway's own window opens over our page
 * (an iframe the gateway hosts), so the buyer never leaves ProfJero
 * Connect. If the gateway script can't load (blocked, offline, old
 * browser), we fall back to the hosted checkout page — same transaction,
 * same reference, so nothing is charged twice.
 */

const SCRIPT_URL = 'https://js.paystack.co/v2/inline.js';

interface PaystackTransaction {
  reference?: string;
  status?: string;
}

interface PaystackPopInstance {
  resumeTransaction(
    accessCode: string,
    callbacks?: {
      onSuccess?: (tx: PaystackTransaction) => void;
      onCancel?: () => void;
      onError?: (err: { message?: string }) => void;
      onLoad?: () => void;
    },
  ): unknown;
}

declare global {
  interface Window {
    PaystackPop?: new () => PaystackPopInstance;
  }
}

let loading: Promise<boolean> | null = null;

function loadScript(timeoutMs = 8000): Promise<boolean> {
  if (window.PaystackPop) return Promise.resolve(true);
  if (loading) return loading;
  loading = new Promise<boolean>((resolve) => {
    const el = document.createElement('script');
    el.src = SCRIPT_URL;
    el.async = true;
    const timer = window.setTimeout(() => resolve(false), timeoutMs);
    el.onload = () => {
      window.clearTimeout(timer);
      resolve(Boolean(window.PaystackPop));
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    document.head.appendChild(el);
  }).then((ok) => {
    if (!ok) loading = null; // allow a later retry
    return ok;
  });
  return loading;
}

/** Warm the script up (e.g. when a bundle is picked) so the window opens instantly. */
export function preloadCheckout(): void {
  void loadScript();
}

/**
 * 'unconfirmed': the customer started paying but the gateway hadn't
 * confirmed within the time limit. They may well have paid: never tell
 * them nothing was charged.
 */
export type CheckoutOutcome = 'paid' | 'closed' | 'redirected' | 'unconfirmed';

/** What our server (asking the gateway about this one payment) says. */
export type PaymentCheck = 'paid' | 'pending' | 'failed' | 'not_started';

/**
 * Gateway statuses meaning "the customer has started paying" (a Mobile
 * Money prompt sent, a card being authorised, ...). Anything else that
 * isn't success/failed means they haven't started yet.
 */
const NOT_STARTED = new Set(['abandoned', 'not_found', 'unknown', '']);
const FAILED = new Set(['failed', 'reversed']);
export function classifyGateway(status: string | null | undefined): PaymentCheck {
  const s = (status ?? '').toLowerCase();
  if (s === 'success') return 'paid';
  if (FAILED.has(s)) return 'failed';
  return NOT_STARTED.has(s) ? 'not_started' : 'pending';
}

export interface CheckoutWatch {
  /** Ask our server, which verifies this one payment with the gateway. */
  check: () => Promise<PaymentCheck>;
  /** Seconds to wait for a confirmation once paying has started (default 60). */
  limitSeconds?: number;
}

/** Test hook: shorter timings (window.__pjCheckoutTiming = { firstMs, everyMs, limitSeconds }). */
interface CheckoutTiming { firstMs?: number; everyMs?: number; giveUpSeconds?: number; limitSeconds?: number }
declare global {
  interface Window { __pjCheckoutTiming?: CheckoutTiming }
}

export interface CheckoutBranding {
  /** What is being paid for, e.g. "1,300 SMS units" or "MTN 5GB to 024 123 4567". */
  item?: string;
}

const FRAME_ID = 'pj-checkout-frame';

/** Take the gateway's window off the screen (it has no close call we can make). */
function closeGatewayWindow(): void {
  document.querySelectorAll('iframe').forEach((f) => {
    const id = f.id || '';
    const src = f.getAttribute('src') || '';
    if (/^inline-(checkout|background)-/.test(id) || /paystack\.(co|com)/.test(src)) f.remove();
  });
}

/**
 * ProfJero-branded surround for the gateway window: a full-screen layer
 * with our logo and a "secure checkout" header under the gateway's own
 * card, so the payment looks like part of ProfJero Connect rather than a
 * separate site. Purely visual; it never shows an amount (the gateway's
 * card is the only place the total appears). Returns a remover.
 */
function showFrame(branding: CheckoutBranding): () => void {
  document.getElementById(FRAME_ID)?.remove();
  const root = document.createElement('div');
  root.id = FRAME_ID;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Secure checkout — ProfJero Connect');
  // Just below the gateway's iframe (which uses the top layer).
  root.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:2147483000', 'display:flex', 'flex-direction:column',
    'background:linear-gradient(160deg,#0b1f4d 0%,#1764e0 55%,#0b1f4d 100%)', 'color:#fff',
    "font-family:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
    'opacity:0', 'transition:opacity .18s ease-out',
  ].join(';');
  const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  root.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;background:rgba(255,255,255,.08);border-bottom:1px solid rgba(255,255,255,.15)">
      <div style="display:flex;align-items:center;gap:10px;min-width:0">
        <img src="/logo-tile.webp" alt="" width="32" height="32" style="width:32px;height:32px;border-radius:8px;background:#fff;flex:none" />
        <div style="min-width:0">
          <div style="font-weight:800;font-size:15px;letter-spacing:-.01em">ProfJero Connect</div>
          <div style="font-size:11px;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Secure checkout${branding.item ? ` · ${esc(branding.item)}` : ''}</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;background:rgba(255,255,255,.14);padding:6px 10px;border-radius:999px;white-space:nowrap">
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
        Encrypted payment
      </div>
    </div>
    <div style="flex:1;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center">
      <div style="max-width:420px">
        <div data-pj-wait>
          ${branding.item ? `<div style="font-size:12px;opacity:.8;text-transform:uppercase;letter-spacing:.08em">Paying for</div><div style="margin-top:4px;font-size:18px;font-weight:700">${esc(branding.item)}</div>` : ''}
          <div style="margin-top:14px;font-size:13px;opacity:.85">Opening secure payment…</div>
        </div>
      </div>
    </div>
    <div style="padding:12px 20px;font-size:11px;opacity:.85;text-align:center;border-top:1px solid rgba(255,255,255,.15)">
      Card and Mobile Money payments are processed securely by our payment partner, Paystack. ProfJero Connect never sees your card or PIN.
    </div>`;
  document.body.appendChild(root);
  // The gateway lays a 75% black backdrop over the page; while our frame
  // is up, let it through so the ProfJero surround is what people see.
  const style = document.createElement('style');
  style.id = `${FRAME_ID}-style`;
  style.textContent = 'iframe[id^="inline-background-"]{background:transparent !important}';
  document.head.appendChild(style);
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => (root.style.opacity = '1'));
  return () => {
    document.body.style.overflow = prevOverflow;
    root.remove();
    style.remove();
  };
}

/** The gateway's card is up (it covers the centre): drop the "opening" text. */
function frameLoaded(): void {
  const el = document.querySelector<HTMLElement>(`#${FRAME_ID} [data-pj-wait]`);
  if (el) el.style.visibility = 'hidden';
}

/**
 * Open the gateway window for an initialised transaction. Resolves when
 * the buyer pays or closes it. Without an access code, or if the window
 * can't open, sends the browser to `fallbackUrl` ('redirected').
 */
export async function openCheckout(
  accessCode: string | null | undefined,
  fallbackUrl: string,
  branding: CheckoutBranding = {},
  watch?: CheckoutWatch,
): Promise<CheckoutOutcome> {
  const redirect = (): CheckoutOutcome => {
    window.location.assign(fallbackUrl);
    return 'redirected';
  };
  if (!accessCode) return redirect();
  const removeFrame = showFrame(branding);
  const ok = await loadScript();
  if (!ok || !window.PaystackPop) {
    removeFrame();
    return redirect();
  }

  const timing = window.__pjCheckoutTiming ?? {};
  // Each check is a server request that reads the database, so ask every 7 s, and
  // stop asking after 2 minutes: the gateway's own success callback and its
  // webhook still confirm a payment finished later.
  const firstMs = timing.firstMs ?? 7000;
  const everyMs = timing.everyMs ?? 7000;
  const limitMs = (timing.limitSeconds ?? watch?.limitSeconds ?? 60) * 1000;
  const giveUpMs = (timing.giveUpSeconds ?? 120) * 1000;

  return new Promise<CheckoutOutcome>((resolve) => {
    let settled = false;
    let timer: number | undefined;
    let startedAt: number | null = null;
    const opened = Date.now();
    const done = (o: CheckoutOutcome) => {
      if (settled) return;
      settled = true;
      if (timer) window.clearTimeout(timer);
      if (o !== 'redirected') {
        closeGatewayWindow();
        removeFrame();
      }
      resolve(o);
    };
    const ask = async (): Promise<PaymentCheck> => {
      try {
        return await watch!.check();
      } catch {
        return 'not_started';
      }
    };
    // While the gateway's window is open, confirm the payment ourselves: its
    // own "checking transaction status" screen can wait forever on Mobile Money.
    const poll = async () => {
      if (settled || !watch) return;
      const r = await ask();
      if (settled) return;
      if (r === 'paid') return done('paid');
      if (r === 'pending' && startedAt === null) startedAt = Date.now();
      if (startedAt !== null && Date.now() - startedAt >= limitMs) return done('unconfirmed');
      // Nothing started after 2 minutes: stop asking and leave the window open (its callbacks still work).
      if (Date.now() - opened >= giveUpMs) return;
      timer = window.setTimeout(poll, everyMs);
    };
    try {
      const pop = new window.PaystackPop!();
      pop.resumeTransaction(accessCode, {
        onLoad: frameLoaded,
        onSuccess: () => done('paid'),
        onCancel: () => {
          if (!watch) return done('closed');
          // Closed while the payment may be going through: ask once before saying anything.
          if (timer) window.clearTimeout(timer);
          void ask().then((r) => done(r === 'paid' ? 'paid' : r === 'pending' || startedAt !== null ? 'unconfirmed' : 'closed'));
        },
        onError: () => done(redirect()),
      });
      // Older script versions don't call onLoad.
      window.setTimeout(frameLoaded, 2500);
      if (watch) timer = window.setTimeout(poll, firstMs);
    } catch {
      removeFrame();
      resolve(redirect());
    }
  });
}

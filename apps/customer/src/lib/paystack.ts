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

/** The script's embed call: it mounts the checkout inside an element of ours. */
interface PaystackEmbedOptions {
  accessCode: string;
  container: string;
  onLoad?: () => void;
  onSuccess?: (tx: PaystackTransaction) => void;
  onCancel?: () => void;
  onError?: (err: { message?: string }) => void;
}
type PaystackPopClass = (new () => PaystackPopInstance) & { setup?: (o: PaystackEmbedOptions) => unknown };

declare global {
  interface Window {
    PaystackPop?: PaystackPopClass;
    /** Test hook: 'embed' uses the embedded window (off for customers). */
    __pjCheckoutMode?: 'embed' | 'popup';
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

const MODAL_ID = 'pj-checkout-modal';
const EMBED_ID = 'pj-checkout-embed';

interface EmbedModal {
  remove: () => void;
  /** The gateway's checkout has drawn inside the modal. */
  loaded: () => void;
}

/**
 * Our own checkout window, with the gateway's checkout embedded inside it:
 * logo, "Secure checkout" and what's being paid for at the top, the
 * gateway's card in the middle, and a close button. It never shows an
 * amount: the gateway's card is the only place the total appears.
 */
function showEmbedModal(branding: CheckoutBranding, onClose: () => void, fallbackUrl: string): EmbedModal {
  document.getElementById(MODAL_ID)?.remove();
  const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const root = document.createElement('div');
  root.id = MODAL_ID;
  root.innerHTML = `
    <div class="pjm-card" role="dialog" aria-modal="true" aria-label="Secure checkout — ProfJero Connect">
      <div class="pjm-head">
        <img src="/logo-tile.webp" alt="" width="32" height="32" />
        <div class="pjm-title">
          <div class="pjm-name">ProfJero Connect</div>
          <div class="pjm-sub">Secure checkout${branding.item ? ` · ${esc(branding.item)}` : ''}</div>
        </div>
        <span class="pjm-lock"><svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>Encrypted</span>
        <button type="button" class="pjm-close" aria-label="Close payment">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <div class="pjm-body">
        <div class="pjm-wait" data-pj-wait role="status"><span class="pjm-spin" aria-hidden="true"></span>Opening secure payment…</div>
        <div id="${EMBED_ID}"></div>
      </div>
      <div class="pjm-foot">
        <span>Card and Mobile Money payments are processed securely by Paystack. ProfJero Connect never sees your card or PIN.</span>
        <a class="pjm-slow" href="${esc(fallbackUrl)}" hidden>Payment not loading? Open the payment page</a>
      </div>
    </div>`;
  const style = document.createElement('style');
  style.id = `${MODAL_ID}-style`;
  style.textContent = `
    #${MODAL_ID}{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(11,31,77,.55);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);font-family:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;opacity:0;transition:opacity .18s ease-out}
    #${MODAL_ID} .pjm-card{display:flex;flex-direction:column;width:min(480px,100%);height:min(740px,calc(100dvh - 48px));background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 24px 64px rgba(2,6,23,.35);border:1px solid rgba(15,23,42,.08)}
    #${MODAL_ID} .pjm-head{display:flex;align-items:center;gap:10px;padding:12px 12px 12px 16px;background:linear-gradient(135deg,#0b1f4d,#1764e0);color:#fff}
    #${MODAL_ID} .pjm-head img{width:32px;height:32px;border-radius:8px;background:#fff;flex:none}
    #${MODAL_ID} .pjm-title{min-width:0;flex:1}
    #${MODAL_ID} .pjm-name{font-weight:800;font-size:15px;letter-spacing:-.01em}
    #${MODAL_ID} .pjm-sub{font-size:12px;opacity:.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #${MODAL_ID} .pjm-lock{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;background:rgba(255,255,255,.16);padding:5px 9px;border-radius:999px;white-space:nowrap}
    #${MODAL_ID} .pjm-close{display:grid;place-items:center;width:36px;height:36px;border:0;border-radius:10px;background:transparent;color:#fff;cursor:pointer}
    #${MODAL_ID} .pjm-close:hover{background:rgba(255,255,255,.14)}
    #${MODAL_ID} .pjm-close:focus-visible{outline:2px solid #fff;outline-offset:1px}
    #${MODAL_ID} .pjm-body{position:relative;flex:1;min-height:0;background:#f1f5f9}
    #${MODAL_ID} #${EMBED_ID}{position:absolute !important;inset:0;height:100%}
    #${MODAL_ID} #${EMBED_ID} iframe{width:100% !important;height:100% !important}
    #${MODAL_ID} .pjm-wait{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:10px;font-size:14px;color:#334155}
    #${MODAL_ID} .pjm-spin{width:18px;height:18px;border-radius:999px;border:2.5px solid #cbd5e1;border-top-color:#1764e0;animation:pjm-spin .8s linear infinite}
    #${MODAL_ID} .pjm-foot{display:flex;flex-direction:column;gap:6px;padding:10px 16px 12px;font-size:11px;line-height:1.4;color:#475569;background:#fff;border-top:1px solid #e2e8f0;text-align:center}
    #${MODAL_ID} .pjm-slow{font-weight:700;color:#1253bd;font-size:12px}
    @keyframes pjm-spin{to{transform:rotate(360deg)}}
    @media (prefers-reduced-motion:reduce){#${MODAL_ID}{transition:none}#${MODAL_ID} .pjm-spin{animation-duration:2.4s}}
    @media (max-width:560px){#${MODAL_ID}{padding:0}#${MODAL_ID} .pjm-card{width:100%;height:100dvh;border-radius:0;border:0}}
    .dark #${MODAL_ID} .pjm-body{background:#0f172a}
    .dark #${MODAL_ID} .pjm-wait{color:#cbd5e1}
    .dark #${MODAL_ID} .pjm-foot{background:#0b1220;color:#94a3b8;border-top-color:#1e293b}
    .dark #${MODAL_ID} .pjm-slow{color:#93c5fd}
    .dark #${MODAL_ID} .pjm-card{background:#0b1220;border-color:#1e293b}`;
  document.head.appendChild(style);
  document.body.appendChild(root);
  const opener = document.activeElement as HTMLElement | null;
  const closeBtn = root.querySelector<HTMLButtonElement>('.pjm-close')!;
  closeBtn.addEventListener('click', onClose);
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
  document.addEventListener('keydown', onKey);
  closeBtn.focus({ preventScroll: true });
  // Still nothing after 15 s (blocked, slow network): offer the gateway's own page, same payment.
  const slow = window.setTimeout(() => { const a = root.querySelector<HTMLElement>('.pjm-slow'); if (a) a.hidden = false; }, 15000);
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => (root.style.opacity = '1'));
  return {
    remove: () => {
      window.clearTimeout(slow);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      root.remove();
      style.remove();
      opener?.focus?.();
    },
    loaded: () => {
      window.clearTimeout(slow);
      const w = root.querySelector<HTMLElement>('[data-pj-wait]');
      if (w) w.style.visibility = 'hidden';
    },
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
  // Our own window with the gateway's checkout inside it; the full-screen
  // surround behind the gateway's popup is the fallback.
  let removeFrame = showFrame(branding);
  const ok = await loadScript();
  if (!ok || !window.PaystackPop) {
    removeFrame();
    return redirect();
  }
  // The embedded window is off: Paystack's embed only serves its legacy page,
  // which won't open a server-created payment (it needs the public key in its
  // address, and the script drops it). Kept for tests, opt-in only.
  const canEmbed = window.__pjCheckoutMode === 'embed' && typeof window.PaystackPop.setup === 'function';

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
    let closing = false;
    const closed = () => {
      if (settled || closing) return;
      closing = true;
      if (!watch) return done('closed');
      // Closed while the payment may be going through: ask once before saying anything.
      if (timer) window.clearTimeout(timer);
      void ask().then((r) => done(r === 'paid' ? 'paid' : r === 'pending' || startedAt !== null ? 'unconfirmed' : 'closed'));
    };
    const popup = () => {
      try {
        const pop = new window.PaystackPop!();
        pop.resumeTransaction(accessCode, {
          onLoad: frameLoaded,
          onSuccess: () => done('paid'),
          onCancel: closed,
          onError: () => done(redirect()),
        });
        // Older script versions don't call onLoad.
        window.setTimeout(frameLoaded, 2500);
      } catch {
        removeFrame();
        settled = true;
        resolve(redirect());
      }
    };
    if (canEmbed) {
      removeFrame();
      const modal = showEmbedModal(branding, closed, fallbackUrl);
      removeFrame = modal.remove;
      try {
        window.PaystackPop!.setup!({
          accessCode,
          container: EMBED_ID,
          onLoad: modal.loaded,
          onSuccess: () => done('paid'),
          onCancel: closed,
          onError: () => done(redirect()),
        });
      } catch {
        // The embed call failed: use the gateway's own window instead.
        modal.remove();
        removeFrame = showFrame(branding);
        popup();
      }
    } else {
      popup();
    }
    if (watch && !settled) timer = window.setTimeout(poll, firstMs);
  });
}

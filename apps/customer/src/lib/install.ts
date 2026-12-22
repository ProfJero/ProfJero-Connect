import { useEffect, useState } from 'react';

/** The browser's install offer (Chrome, Edge, Samsung Internet, Android). */
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
declare global {
  interface Window { __pjInstall?: InstallEvent | null }
}

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
export const isIOS = /iphone|ipad|ipod/i.test(ua) || (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true);

/** Registers the service worker (not on localhost, so tests and dev stay plain). */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}

/**
 * Whether we can offer "Install app", and the action:
 *  - 'prompt': one tap opens the browser's own install dialog;
 *  - 'ios': Safari has no prompt, so we show the three steps;
 *  - null: already installed, or this browser can't install apps.
 */
export function useInstall() {
  const [mode, setMode] = useState<'prompt' | 'ios' | null>(() =>
    isStandalone() ? null : window.__pjInstall ? 'prompt' : isIOS ? 'ios' : null,
  );
  useEffect(() => {
    if (isStandalone()) return;
    const ready = () => setMode('prompt');
    const done = () => { window.__pjInstall = null; setMode(null); };
    window.addEventListener('pj-install', ready);
    window.addEventListener('appinstalled', done);
    return () => { window.removeEventListener('pj-install', ready); window.removeEventListener('appinstalled', done); };
  }, []);
  /** Returns true when the browser's dialog was shown; false means show the iOS steps. */
  const install = async () => {
    const ev = window.__pjInstall;
    if (!ev) return false;
    await ev.prompt();
    const choice = await ev.userChoice.catch(() => null);
    window.__pjInstall = null;
    setMode(choice?.outcome === 'accepted' ? null : isIOS ? 'ios' : null);
    return true;
  };
  return { mode, install };
}

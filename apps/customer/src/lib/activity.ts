/**
 * Is someone looking at the page? Automatic refreshes run only while the tab
 * is visible and the person has done something (moved the pointer, typed,
 * scrolled, touched) in the last 10 minutes. When they come back after being
 * away for at least a minute (tab shown again, or activity after idling),
 * resume listeners fire once so the page refreshes once.
 *
 * Each automatic refresh reads the database, which has a free daily quota.
 */
import { useEffect, useRef } from 'react';

export const IDLE_MS = 10 * 60_000;
/** Away at least this long before coming back counts as a resume. */
const MIN_AWAY_MS = 60_000;

let lastActivity = Date.now();
let active = true;
let inactiveSince: number | null = null;
let installed = false;
const listeners = new Set<() => void>();
/** Fired on every return to active, however short the time away. */
const anyReturn = new Set<() => void>();

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

function update(): void {
  const now = Date.now();
  const isActive = visible() && now - lastActivity < IDLE_MS;
  if (active && !isActive) {
    // Became inactive: idle counts from the last activity, hidden from now.
    inactiveSince = visible() ? lastActivity + IDLE_MS : now;
  } else if (!active && isActive) {
    const away = inactiveSince === null ? 0 : now - inactiveSince;
    inactiveSince = null;
    for (const fn of [...anyReturn]) fn();
    if (away >= MIN_AWAY_MS) for (const fn of [...listeners]) fn();
  }
  active = isActive;
}

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const poke = () => {
    lastActivity = Date.now();
    update();
  };
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll', 'focus']) {
    window.addEventListener(ev, poke, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (visible()) lastActivity = Date.now(); // coming back to the tab is activity
    update();
  });
  window.setInterval(update, 30_000);
}

/** True while the tab is visible and the person was active in the last 10 minutes. */
export function isActive(): boolean {
  install();
  update();
  return active;
}

/** Call fn once each time the person comes back. Returns an unsubscribe. */
export function onResume(fn: () => void): () => void {
  install();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** React: run fn once each time the person comes back (always the latest fn). */
export function useResume(fn: () => void): void {
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  });
  useEffect(() => onResume(() => ref.current()), []);
}

/** Resolves at once if active, otherwise when the person comes back. */
export function whenActive(): Promise<void> {
  if (isActive()) return Promise.resolve();
  return new Promise((resolve) => {
    install();
    const done = () => {
      anyReturn.delete(done);
      resolve();
    };
    anyReturn.add(done);
  });
}

/** For tests. */
export function _setLastActivity(at: number): void {
  lastActivity = at;
  update();
}

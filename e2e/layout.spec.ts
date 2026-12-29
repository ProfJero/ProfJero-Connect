import type { Page } from '@playwright/test';
import { test, expect, adminLogin, customerSignup, ADMIN_URL, CUSTOMER_URL } from './fixtures';

/**
 * Signed-in layout fills the screen at every width: no white band at the
 * bottom, no sideways scrolling, nothing cut off on the right. Checked on
 * every dashboard page, customer in light and dark, admin in light.
 */
const WIDTHS = [320, 390, 768, 1024, 1440];
const HEIGHT = 760;

const CUSTOMER_PAGES = [
  '/dashboard', '/services', '/messaging', '/messaging/sms', '/messaging/sender-ids', '/messaging/sender-ids/request',
  '/messaging/campaigns', '/messaging/history', '/contacts', '/contacts/groups',
  '/services/data', '/services/data/orders', '/services/checkers', '/services/checkers/orders', '/services/airtime',
  '/wallet', '/wallet/add-funds', '/transactions', '/api', '/notifications', '/settings',
];

const ADMIN_PAGES = [
  '/dashboard', '/alerts', '/projects', '/sender-ids', '/pricing', '/sms-logs', '/wallets', '/payments', '/providers',
  '/providers/data/bundles', '/providers/data/orders', '/providers/data', '/providers/checkers', '/providers/airtime', '/checkers', '/reports', '/reports/annual',
  '/settings', '/settings?tab=services', '/monitoring', '/send-sms',
];

async function checkFills(page: Page, label: string) {
  const m = await page.evaluate(() => {
    const shell = document.querySelector('[data-app-shell]') as HTMLElement | null;
    const scroller = document.querySelector('[data-app-scroll]') as HTMLElement | null;
    const main = scroller?.querySelector('main') as HTMLElement | null;
    const offRight = [...document.querySelectorAll<HTMLElement>('[data-app-scroll] main *')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return false;
        // Inside a horizontal scroller (wide tables) is fine.
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const o = getComputedStyle(p).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden') return false;
        }
        return r.right > window.innerWidth + 1;
      })
      .slice(0, 3)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`);
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      docH: document.documentElement.scrollHeight,
      docW: document.documentElement.scrollWidth,
      shellH: shell ? Math.round(shell.getBoundingClientRect().height) : -1,
      scrollerBottom: scroller ? Math.round(scroller.getBoundingClientRect().bottom) : -1,
      mainBottom: main ? Math.round(main.getBoundingClientRect().bottom) : -1,
      scrollerContentH: scroller ? scroller.scrollHeight : -1,
      scrollerClientH: scroller ? scroller.clientHeight : -1,
      offRight,
    };
  });
  expect(m.shellH, `${label}: layout is ${m.shellH}px tall on a ${m.vh}px screen`).toBe(m.vh);
  expect(m.docH, `${label}: the page itself scrolls (${m.docH}px on ${m.vh}px), showing a band below the layout`).toBeLessThanOrEqual(m.vh + 1);
  expect(m.docW, `${label}: page is ${m.docW}px wide on a ${m.vw}px screen`).toBeLessThanOrEqual(m.vw + 1);
  expect(m.scrollerBottom, `${label}: content area stops ${m.vh - m.scrollerBottom}px above the bottom`).toBe(m.vh);
  // On short pages the content (main) reaches the bottom of the screen, so the page colour fills it.
  if (m.scrollerContentH <= m.scrollerClientH && m.mainBottom >= 0) {
    expect(m.mainBottom, `${label}: content ends ${m.vh - m.mainBottom}px above the bottom on a short page`).toBeGreaterThanOrEqual(m.vh - 90);
  }
  expect(m.offRight, `${label}: cut off on the right`).toEqual([]);
}

test.describe('layout fills the screen @layout', () => {
  test.describe.configure({ timeout: 600_000 });

  test('customer dashboard pages, light and dark, 320–1440px', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    await customerSignup(page, 'Layout Org');
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => localStorage.setItem('profjeroconnect.theme', t), theme);
      for (const path of CUSTOMER_PAGES) {
        await page.setViewportSize({ width: 1440, height: HEIGHT });
        await page.goto(`${CUSTOMER_URL}${path}`);
        await page.locator('[data-app-scroll] main').first().waitFor({ timeout: 15_000 });
        await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
        expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark');
        for (const w of WIDTHS) {
          await page.setViewportSize({ width: w, height: HEIGHT });
          await page.waitForTimeout(60);
          await checkFills(page, `customer ${path} ${w}px ${theme}`);
        }
      }
    }
  });

  test('admin pages, 320–1440px', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    await adminLogin(page);
    for (const path of ADMIN_PAGES) {
      await page.setViewportSize({ width: 1440, height: HEIGHT });
      await page.goto(`${ADMIN_URL}${path}`);
      await page.locator('[data-app-scroll] main').first().waitFor({ timeout: 15_000 });
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
      for (const w of WIDTHS) {
        await page.setViewportSize({ width: w, height: HEIGHT });
        await page.waitForTimeout(60);
        await checkFills(page, `admin ${path} ${w}px`);
      }
    }
  });

  test('bells and top-bar menus stay fully on screen, 320–1440px', async ({ page }) => {
    const onScreen = async (label: string) => {
      const boxes = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"]')]
          .filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed')
          .map((el) => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), w: Math.round(r.width), name: el.getAttribute('aria-label') ?? el.id }; })
          .filter((b) => b.w > 0),
      );
      expect(boxes.length, `${label}: panel opened`).toBeGreaterThan(0);
      const vw = page.viewportSize()!.width;
      for (const b of boxes) {
        expect(b.l, `${label}: "${b.name}" starts ${-b.l}px off the left edge`).toBeGreaterThanOrEqual(0);
        expect(b.r, `${label}: "${b.name}" ends ${b.r - vw}px off the right edge`).toBeLessThanOrEqual(vw);
        expect(b.t, `${label}: "${b.name}" starts above the screen`).toBeGreaterThanOrEqual(0);
      }
    };
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    await customerSignup(page, 'Bell Org');
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: HEIGHT });
      await page.goto(`${CUSTOMER_URL}/dashboard`);
      const bell = page.getByRole('button', { name: /^Notifications/ });
      await bell.click();
      await onScreen(`customer bell ${w}px`);
      await page.keyboard.press('Escape');
    }
    await adminLogin(page);
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: HEIGHT });
      await page.goto(`${ADMIN_URL}/dashboard`);
      await page.getByRole('button', { name: /^Alerts/ }).click();
      await onScreen(`admin bell ${w}px`);
      await page.keyboard.press('Escape');
    }
  });
});

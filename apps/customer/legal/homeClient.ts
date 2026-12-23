/**
 * The home page's only script (built into /home.js, loaded with `defer`).
 * The page works without it; this adds the interactive parts:
 *  - network / use-case / code tabs (ARIA tabs pattern, arrow keys)
 *  - quick data buy: network from the number, price as you choose
 *  - the SMS calculator, using the same tier maths as checkout
 *  - copy buttons, "See all" bundles
 *  - a fallback that loads live prices if the server could not
 */
import { buildSmsTiers, quoteSmsByAmount, quoteSmsByUnits, type SmsTierSettings } from '../../../packages/shared/src/lib/smsTiers.ts';
import { detectGhanaNetwork } from '../../../packages/shared/src/lib/networks.ts';
import { isInNightWindow } from '../../../packages/shared/src/lib/nightNotice.ts';
import { pjMoney, pjRate, pjUnits } from '../pages-worker/pricingRender.js';
import { pjHomeData, pjHomeQbOptions, pjHomeHeroCard, pjHomeMinRate, pjHomeSms, pjHomeStats, pjHomeTestimonials, pjHomeBadge, dataState, smsPackages } from '../pages-worker/homeRender.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => Array.from(root.querySelectorAll(sel)) as T[];

const api = (document.body.getAttribute('data-api') || '').replace(/\/+$/, '');

function readJson(id: string): Json {
  const el = document.getElementById(id);
  if (!el || el.hasAttribute('data-pending')) return null;
  try {
    return JSON.parse(el.textContent || 'null');
  } catch {
    return null;
  }
}

async function get(path: string): Promise<Json> {
  if (!api) return null;
  try {
    const r = await fetch(api + path);
    return r.ok ? r.json() : null;
  } catch {
    return null;
  }
}

function fill(sel: string, html: string) {
  const el = $(sel);
  if (el && el.hasAttribute('data-pending')) {
    el.innerHTML = html;
    el.removeAttribute('data-pending');
  }
}

/* ---------- tabs (data-tabs container; buttons role=tab) ---------- */

function initTabs(root: ParentNode = document) {
  $$('[role="tablist"]', root).forEach((list) => {
    if ((list as any)._tabs) return;
    (list as any)._tabs = true;
    const tabs = $$<HTMLButtonElement>('[role="tab"]', list);
    const select = (tab: HTMLButtonElement, focus: boolean) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute('aria-controls') || '');
        if (panel) {
          panel.classList.toggle('active', on);
          panel.hidden = !on;
        }
      });
      if (focus) tab.focus();
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t, false));
      t.addEventListener('keydown', (e) => {
        const k = e.key;
        let n = -1;
        if (k === 'ArrowRight' || k === 'ArrowDown') n = (i + 1) % tabs.length;
        else if (k === 'ArrowLeft' || k === 'ArrowUp') n = (i - 1 + tabs.length) % tabs.length;
        else if (k === 'Home') n = 0;
        else if (k === 'End') n = tabs.length - 1;
        if (n >= 0) {
          e.preventDefault();
          select(tabs[n], true);
        }
      });
    });
    const current = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
    if (current) select(current, false);
  });
  $$<HTMLButtonElement>('.see-all', root).forEach((b) => {
    if ((b as any)._see) return;
    (b as any)._see = true;
    b.addEventListener('click', () => {
      const panel = b.closest('.net-panel');
      const open = !panel?.classList.contains('all');
      panel?.classList.toggle('all', open);
      b.setAttribute('aria-expanded', String(open));
      b.textContent = open ? 'Show fewer' : b.getAttribute('data-label') || b.textContent;
    });
    b.setAttribute('data-label', b.textContent || '');
  });
}

/* ---------- quick data buy ---------- */

function initQuickBuy(catalog: Json) {
  const form = $<HTMLFormElement>('form.qb');
  if (!form) return;
  const select = $<HTMLSelectElement>('#qb-bundle', form)!;
  const number = $<HTMLInputElement>('#qb-number', form)!;
  const hint = $('#qb-hint', form)!;
  const total = $('#qb-total', form)!;
  const radios = $$<HTMLInputElement>('input[name="network"]', form);
  const all = $$<HTMLOptionElement>('option[data-net]', select).map((o) => ({ value: o.value, net: o.getAttribute('data-net') || '', label: o.textContent || '', price: Number(o.getAttribute('data-price')) }));
  const state = catalog ? dataState(catalog) : form.getAttribute('data-state') || 'open';
  form.setAttribute('data-state', state);
  // Night-time notice (Ghana time), only between its hours and while sales are open.
  const night = $('.qb-night', form);
  const n = catalog?.nightNotice;
  if (night && n && state === 'open' && isInNightWindow(n.start, n.end)) {
    night.textContent = n.message;
    night.hidden = false;
  }
  const nets = new Set(all.map((o) => o.net));
  radios.forEach((r) => {
    const has = nets.has(r.value);
    r.disabled = !has;
    r.closest('label')?.classList.toggle('none', !has);
  });

  const net = () => radios.find((r) => r.checked)?.value || '';
  const render = () => {
    const keep = select.value;
    select.innerHTML = '';
    const head = document.createElement('option');
    head.value = '';
    head.textContent = 'Choose a bundle';
    select.appendChild(head);
    all.filter((o) => o.net === net()).forEach((o) => {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    });
    const still = all.find((o) => o.value === keep && o.net === net());
    if (still) select.value = keep;
    else {
      // Default to a popular size (5GB when there is one).
      const list = all.filter((o) => o.net === net());
      const pick = list.find((o) => /^5\s*GB/i.test(o.label)) || list[Math.min(2, list.length - 1)];
      if (pick) select.value = pick.value;
    }
    price();
  };
  const price = () => {
    const o = all.find((x) => x.value === select.value);
    total.textContent = o ? pjMoney(o.price) : '—';
  };
  radios.forEach((r) => r.addEventListener('change', render));
  select.addEventListener('change', price);
  number.addEventListener('input', () => {
    const n = detectGhanaNetwork(number.value);
    if (n && nets.has(n)) {
      hint.textContent = `${n} number`;
      const r = radios.find((x) => x.value === n);
      if (r && !r.checked) {
        r.checked = true;
        render();
      }
    } else hint.textContent = n ? `${n} number (no ${n} bundles on sale right now)` : '';
  });
  if (!radios.some((r) => r.checked && !r.disabled)) {
    const first = radios.find((r) => !r.disabled);
    if (first) first.checked = true;
  }
  render();
  form.addEventListener('submit', (e) => {
    if (state !== 'open') {
      e.preventDefault();
      return;
    }
    // Leave out an empty number so /data doesn't open with a blank field error.
    if (!number.value.trim()) number.disabled = true;
    setTimeout(() => (number.disabled = false), 0);
  });
}

/* ---------- SMS calculator ---------- */

function initCalculator(pricing: Json) {
  const box = $('.calc');
  if (!box) return;
  const svc = pricing?.services?.find((s: Json) => s.service === 'sms' && s.active !== false);
  const input = $<HTMLInputElement>('#calc-in', box)!;
  const out = $('#calc-out', box)!;
  const cta = $<HTMLAnchorElement>('#calc-cta', box)!;
  const prefix = $('#calc-prefix', box)!;
  const label = $('#calc-label', box)!;
  const modes = $$<HTMLInputElement>('input[name="calc-mode"]', box);
  if (!svc) {
    out.innerHTML = '<p class="calc-err">SMS top-ups are not available right now.</p>';
    return;
  }
  // The public catalogue lists only packages on sale (same as the app's top-up screen).
  const pkgs = smsPackages(pricing).map((p: Json) => ({ ...p, active: true }));
  const settings: SmsTierSettings = {
    customTiers: svc.customTiers ?? [],
    usePackageRates: svc.usePackageRates !== false,
    minCustomAmountGhs: svc.minCustomAmountGhs ?? 1,
    maxCustomAmountGhs: svc.maxCustomAmountGhs ?? null,
  };
  const tiers = buildSmsTiers(settings, pkgs);
  box.classList.add('ready');

  const mode = () => (modes.find((m) => m.checked)?.value === 'units' ? 'units' : 'amount');
  const run = () => {
    const raw = input.value.replace(/[,\s]/g, '');
    const v = Number(raw);
    const byUnits = mode() === 'units';
    if (!raw) {
      out.innerHTML = `<p class="calc-err">${byUnits ? 'Enter how many messages you want to send.' : 'Enter an amount.'}</p>`;
      return;
    }
    const q = byUnits ? quoteSmsByUnits(settings, tiers, Math.round(v)) : quoteSmsByAmount(settings, tiers, v);
    if (!q.ok) {
      out.innerHTML = `<p class="calc-err">${q.error}</p>`;
      cta.href = '/wallet/add-funds';
      return;
    }
    const tierName = q.tier.label.replace(/ rate$/i, '');
    out.innerHTML = byUnits
      ? `<p class="calc-big"><strong>${pjMoney(q.amountGhs)}</strong> <span>to top up</span></p> <p class="calc-meta"><span>You get <b>${pjUnits(q.units)}</b> units.</span> <span>Rate <b>${pjRate(q.tier.rateGhs)}</b> per SMS.</span> <span>Tier <b>${tierName}</b>.</span></p>`
      : `<p class="calc-big"><strong>${pjUnits(q.units)}</strong> <span>SMS units</span></p> <p class="calc-meta"><span>Rate <b>${pjRate(q.tier.rateGhs)}</b> per SMS.</span> <span>Tier <b>${tierName}</b>.</span></p>`;
    cta.href = `/wallet/add-funds?amount=${q.amountGhs.toFixed(2)}`;
    cta.textContent = `Top up ${pjMoney(q.amountGhs)}`;
  };
  modes.forEach((m) =>
    m.addEventListener('change', () => {
      const units = mode() === 'units';
      prefix.textContent = units ? 'SMS' : 'GH₵';
      label.textContent = units ? 'Messages you want to send' : 'Amount you top up';
      input.value = units ? '1000' : '100';
      input.setAttribute('inputmode', units ? 'numeric' : 'decimal');
      run();
    }),
  );
  input.addEventListener('input', run);
  run();
}

/* ---------- copy buttons ---------- */

function initCopy() {
  $$<HTMLButtonElement>('[data-copy]').forEach((b) => {
    b.hidden = false;
    b.addEventListener('click', async () => {
      const panel = document.getElementById(b.getAttribute('data-copy') || '');
      const active = panel ? $('.code-panel.active code', panel) || $('code', panel) : null;
      if (!active) return;
      try {
        await navigator.clipboard.writeText(active.textContent || '');
        b.textContent = 'Copied';
      } catch {
        b.textContent = 'Press Ctrl+C to copy';
        const range = document.createRange();
        range.selectNodeContents(active);
        const sel = getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      setTimeout(() => (b.textContent = 'Copy'), 2000);
    });
  });
}

/* ---------- start ---------- */

async function main() {
  initTabs();
  initCopy();
  let pricing = readJson('pj-pricing');
  let catalog = readJson('pj-catalog');
  const loads: Promise<void>[] = [];
  if (!pricing) {
    loads.push(
      get('/v1/pricing').then((p) => {
        pricing = p;
        if (!p) return fill('[data-live="home-sms"]', '<p class="notice">Live prices could not be loaded just now. See the <a href="/pricing">pricing page</a>.</p>');
        fill('[data-live="home-sms"]', pjHomeSms(p));
        fill('[data-live="min-rate"]', pjHomeMinRate(p) || '—');
      }),
    );
  }
  if (!catalog) {
    loads.push(
      get('/public/data/bundles').then((c) => {
        catalog = c;
        if (!c) return fill('[data-live="home-data"]', '<p class="notice">Live prices could not be loaded just now. Please refresh, or open <a href="/data">Buy data</a>.</p>');
        fill('[data-live="home-data"]', pjHomeData(c));
        fill('[data-live="qb-options"]', pjHomeQbOptions(c));
        fill('[data-live="hero-card"]', pjHomeHeroCard(c));
        initTabs($('#data') || document);
      }),
    );
  }
  const quotes = $('[data-live="home-quotes"]');
  if (quotes?.hidden && $('[data-live="home-quotes"][data-check]')) {
    loads.push(
      get('/public/home').then((h) => {
        if (!h) return;
        const s = pjHomeStats(h);
        const t = pjHomeTestimonials(h);
        const stats = $('[data-live="home-stats"]');
        if (s && stats) {
          stats.innerHTML = s;
          stats.hidden = false;
        }
        if (t) {
          quotes.innerHTML = t;
          quotes.hidden = false;
        }
        if (h.whatsapp) $$<HTMLAnchorElement>('a[data-wa]').forEach((a) => (a.href = 'https://wa.me/' + h.whatsapp));
        $$<HTMLElement>('[data-badge]').forEach((el) => {
          const t = pjHomeBadge(h, el.dataset.badge ?? '');
          if (t) { el.textContent = t; el.hidden = false; }
        });
      }),
    );
  }
  await Promise.all(loads);
  initQuickBuy(catalog);
  initCalculator(pricing);
}

void main();

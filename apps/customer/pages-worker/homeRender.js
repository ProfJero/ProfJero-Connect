/**
 * Live parts of the public home page, as HTML strings.
 *
 * Same code in two places: the Pages worker fills the page on the server
 * (readable without JavaScript), and the page's own script (home.js) uses
 * it as a fallback when the server could not reach the API.
 *
 * Inputs are exactly what the API returns: GET /v1/pricing,
 * GET /public/data/bundles and GET /public/home. Prices are never worked
 * out here beyond per-unit and per-GB figures for display.
 */
import { pjEsc, pjMoney, pjRate, pjUnits } from './pricingRender.js';

export const NET_ORDER = ['MTN', 'Telecel', 'AirtelTigo'];

/** "1GB" → 1, "500MB" → 0.5; null when the size isn't a plain amount. */
export function sizeGb(size) {
  var m = /([\d.]+)\s*(GB|MB|TB)/i.exec(String(size || ''));
  if (!m) return null;
  var n = Number(m[1]);
  var u = m[2].toUpperCase();
  return u === 'MB' ? n / 1024 : u === 'TB' ? n * 1024 : n;
}

export function netKey(b) {
  return b.networkKey || b.network;
}

export function netSlug(n) {
  return String(n).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Bundles grouped by network in display order, each list smallest first. */
export function groupBundles(catalog) {
  var bundles = (catalog && catalog.bundles) || [];
  var nets = [];
  bundles.forEach(function (b) {
    if (nets.indexOf(netKey(b)) < 0) nets.push(netKey(b));
  });
  nets.sort(function (a, b) {
    var ia = NET_ORDER.indexOf(a), ib = NET_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return nets.map(function (n) {
    var list = bundles.filter(function (b) { return netKey(b) === n; }).sort(function (a, b) {
      var ga = sizeGb(a.size), gb = sizeGb(b.size);
      return (ga == null ? 1e9 : ga) - (gb == null ? 1e9 : gb) || a.sellPriceGhs - b.sellPriceGhs;
    });
    return { network: n, bundles: list };
  });
}

/** 'open' | 'paused' (prices shown, buying off) | 'soon' (nothing on sale). */
export function dataState(catalog) {
  var bundles = (catalog && catalog.bundles) || [];
  if (!bundles.length) return 'soon';
  return catalog.checkoutEnabled === false ? 'paused' : 'open';
}

var PHONE_COUNT = 6;

/** Network tabs and bundle cards. */
export function pjHomeData(catalog) {
  var state = dataState(catalog);
  if (state === 'soon') {
    return '<div class="soon" role="status"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>' +
      '<div><h3>Data sales are back soon</h3><p>We are restocking bundles for MTN, Telecel and AirtelTigo. Please check back shortly.</p>' +
      '<p class="soon-links"><a href="/data/track">Track an existing order</a><a href="/signup">Create a free account</a></p></div></div>';
  }
  var groups = groupBundles(catalog);
  var html = '';
  if (state === 'paused') {
    html += '<p class="notice" role="status"><strong>Temporarily paused.</strong> ' +
      pjEsc(catalog.checkoutMessage || 'Data purchases are paused for a moment.') + ' Prices below are current.</p>';
  }
  html += '<div class="net-tabs" role="tablist" aria-label="Choose a network">';
  groups.forEach(function (g, i) {
    var s = netSlug(g.network);
    html += '<button type="button" role="tab" id="tab-' + s + '" aria-controls="panel-' + s + '" aria-selected="' + (i === 0) + '" tabindex="' + (i === 0 ? 0 : -1) + '">' +
      '<i class="dot ' + s + '" aria-hidden="true"></i>' + pjEsc(g.network) + '<span class="count">' + g.bundles.length + '</span></button>';
  });
  html += '</div>';
  groups.forEach(function (g, i) {
    var s = netSlug(g.network);
    html += '<div class="net-panel' + (i === 0 ? ' active' : '') + '" role="tabpanel" id="panel-' + s + '" aria-labelledby="tab-' + s + '" tabindex="0">' +
      '<h3 class="panel-h">' + pjEsc(g.network) + ' data bundles</h3><ul class="bundles">';
    g.bundles.forEach(function (b, j) {
      var gb = sizeGb(b.size);
      var per = gb ? pjMoney(b.sellPriceGhs / gb) + ' per GB' : '';
      var label = pjEsc(g.network + ' ' + b.size + ', ' + pjMoney(b.sellPriceGhs));
      var buy = state === 'paused'
        ? '<span class="b-buy off">Paused</span>'
        : '<a class="b-buy" href="/data?network=' + encodeURIComponent(g.network) + '&amp;bundle=' + encodeURIComponent(b.id) + '" aria-label="Buy ' + label + '">Buy</a>';
      html += '<li class="bundle' + (j >= PHONE_COUNT ? ' more' : '') + '"><span class="b-size">' + pjEsc(b.size) + '</span>' +
        '<span class="b-price">' + pjMoney(b.sellPriceGhs) + '</span>' +
        (per ? '<span class="b-per">' + per + '</span>' : '') + buy + '</li>';
    });
    html += '</ul>';
    if (g.bundles.length > PHONE_COUNT) {
      html += '<button type="button" class="see-all" aria-expanded="false" aria-controls="panel-' + s + '">See all ' + g.bundles.length + ' ' + pjEsc(g.network) + ' bundles</button>';
    }
    html += '</div>';
  });
  return html;
}

/** Bundle choices for the quick-buy form (also works without JavaScript). */
export function pjHomeQbOptions(catalog) {
  var groups = groupBundles(catalog);
  if (!groups.length) return '<option value="">No bundles on sale right now</option>';
  var html = '<option value="">Choose a bundle</option>';
  groups.forEach(function (g) {
    html += '<optgroup label="' + pjEsc(g.network) + '">';
    g.bundles.forEach(function (b) {
      html += '<option value="' + pjEsc(b.id) + '" data-net="' + pjEsc(g.network) + '" data-price="' + Number(b.sellPriceGhs) + '">' + pjEsc(b.size) + ' · ' + pjMoney(b.sellPriceGhs) + '</option>';
    });
    html += '</optgroup>';
  });
  return html;
}

/** The decorative "Delivered" card in the hero: a real bundle and price, or no price at all. */
export function pjHomeHeroCard(catalog) {
  var groups = groupBundles(catalog);
  var pick = null;
  groups.forEach(function (g) {
    g.bundles.forEach(function (b) {
      if (!pick && g.network === 'MTN' && sizeGb(b.size) === 5) pick = { n: g.network, b: b };
    });
  });
  if (!pick && groups[0]) pick = { n: groups[0].network, b: groups[0].bundles[Math.min(2, groups[0].bundles.length - 1)] };
  if (!pick) return '<span class="dc-net">Data</span><span class="dc-size">Data bundles</span><span class="dc-ok dc-soon">Back soon</span>';
  return '<span class="dc-row"><span class="dc-net ' + netSlug(pick.n) + '">' + pjEsc(pick.n) + '</span><span class="dc-amt">' + pjMoney(pick.b.sellPriceGhs) + '</span></span>' +
    '<span class="dc-size">' + pjEsc(pick.b.size) + ' data bundle</span><span class="dc-to">To 024 ••• 4567</span>' +
    '<span class="dc-ok"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>Delivered</span>';
}

function smsService(pricing) {
  var svc = pricing && pricing.services && pricing.services.filter(function (s) { return s.service === 'sms'; })[0];
  return svc && svc.active !== false ? svc : null;
}

export function smsPackages(pricing) {
  var svc = smsService(pricing);
  return svc ? (svc.packages || []).filter(function (p) { return p.active !== false; }).sort(function (a, b) { return (a.displayOrder || 0) - (b.displayOrder || 0) || a.priceGhs - b.priceGhs; }) : [];
}

/** Lowest rate per unit across packages and custom-amount bands. */
export function pjHomeMinRate(pricing) {
  var svc = smsService(pricing);
  if (!svc) return '';
  var rates = [];
  (svc.packages || []).forEach(function (p) { if (p.active !== false && p.units > 0) rates.push(p.priceGhs / p.units); });
  (svc.effectiveTiers || []).forEach(function (t) { if (t.rateGhs > 0) rates.push(t.rateGhs); });
  return rates.length ? pjRate(Math.min.apply(null, rates)) : '';
}

/** SMS packages: cards on larger screens, a compact list on phones (CSS). */
export function pjHomeSms(pricing) {
  var pkgs = smsPackages(pricing);
  if (!pkgs.length) return '<p class="notice">SMS packages are not available right now. Please check back soon.</p>';
  var best = pkgs.reduce(function (m, p) { return p.units / p.priceGhs > m.units / m.priceGhs ? p : m; }, pkgs[0]);
  var rec = pkgs.filter(function (p) { return /growth/i.test(p.name); })[0] || null;
  var html = '<ul class="pkgs">';
  pkgs.forEach(function (p) {
    var tag = p === rec ? '<span class="tag rec">Recommended</span>' : p === best && pkgs.length > 1 ? '<span class="tag best">Best value</span>' : '';
    html += '<li class="pkg' + (p === rec ? ' rec' : '') + '">' + tag +
      '<h3 class="pkg-name">' + pjEsc(p.name) + '</h3>' +
      '<p class="pkg-price">' + pjMoney(p.priceGhs) + '</p>' +
      '<p class="pkg-units"><strong>' + pjUnits(p.units) + '</strong> SMS</p>' +
      '<p class="pkg-rate">' + pjRate(p.priceGhs / p.units) + ' each</p>' +
      '<a class="pkg-buy" href="/wallet/add-funds?package=' + encodeURIComponent(p.id) + '" aria-label="Buy ' + pjEsc(p.name) + ': ' + pjUnits(p.units) + ' SMS for ' + pjMoney(p.priceGhs) + '">Buy</a></li>';
  });
  return html + '</ul>';
}

/** Live totals strip; empty unless turned on in admin. `home` = GET /public/home body. */
export function pjHomeStats(home) {
  var s = home && home.stats;
  if (!s) return '';
  var item = function (n, label) { return '<div><strong>' + pjUnits(n) + '</strong><span>' + label + '</span></div>'; };
  return '<div class="stats">' + item(s.smsDelivered, 'SMS delivered') + item(s.bundlesDelivered, 'data bundles delivered') + '</div>';
}

/** Real testimonials from admin; empty (section hidden) when there are none. */
export function pjHomeTestimonials(home) {
  var list = (home && home.testimonials) || [];
  if (!list.length) return '';
  return '<h2 id="said-h" class="h2 center">What customers say</h2><ul class="quotes">' + list.map(function (t) {
    return '<li><blockquote><p>“' + pjEsc(t.quote) + '”</p></blockquote><p class="who"><strong>' + pjEsc(t.name) + '</strong>' + (t.role ? '<span>' + pjEsc(t.role) + '</span>' : '') + '</p></li>';
  }).join('') + '</ul>';
}

/** The badge for one service ("New", "Soon"…), set in admin → Settings → Services; null for none. */
export function pjHomeBadge(home, id) {
  var t = home && home.badges && home.badges[id];
  return typeof t === 'string' && t.trim() ? t.trim().slice(0, 14) : null;
}

/** A JSON blob for the page script; `<` escaped so it can't close the script tag. */
export function pjJson(value) {
  return JSON.stringify(value == null ? null : value).replace(/</g, '\\u003c');
}

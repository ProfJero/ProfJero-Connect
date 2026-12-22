/**
 * Live price tables for /pricing, as HTML strings.
 *
 * Used in two places with the same code:
 *  - the Pages worker, which writes them into the page on the server
 *    (readable without JavaScript and by search engines);
 *  - the page itself, as a fallback when the server could not reach the
 *    API (the functions are inlined with Function#toString, so each one
 *    must be self-contained apart from calling the others listed in
 *    PRICING_RENDER_FUNCTIONS).
 *
 * Input is exactly what the API returns: GET /v1/pricing and
 * GET /public/data/bundles. Prices are never computed here beyond the
 * per-unit figure the API already supplies, so the page always matches
 * what checkout charges.
 */

export function pjEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

export function pjMoney(n) {
  var v = Number(n);
  if (!isFinite(v)) return '—';
  return 'GH₵' + v.toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function pjRate(n) {
  var v = Number(n);
  if (!isFinite(v)) return '—';
  return 'GH₵' + (Math.round(v * 10000) / 10000).toFixed(4).replace(/0{1,2}$/, '');
}

export function pjUnits(n) {
  return Number(n).toLocaleString('en-GH');
}

/** SMS packages + custom-amount rates. `pricing` = GET /v1/pricing body. */
export function pjRenderSms(pricing) {
  var svc = pricing && pricing.services && pricing.services.filter(function (s) { return s.service === 'sms'; })[0];
  if (!svc || svc.active === false) {
    return '<p class="note">SMS top-ups are not available right now. Please check back soon.</p>';
  }
  var pkgs = (svc.packages || []).filter(function (p) { return p.active !== false; })
    .sort(function (a, b) { return (a.displayOrder || 0) - (b.displayOrder || 0) || a.priceGhs - b.priceGhs; });
  var html = '';
  if (pkgs.length) {
    var best = pkgs.reduce(function (m, p) { return p.units / p.priceGhs > m.units / m.priceGhs ? p : m; }, pkgs[0]);
    html += '<div class="cards">';
    pkgs.forEach(function (p) {
      var rate = p.effectiveRate || p.priceGhs / p.units;
      html += '<div class="card' + (p === best && pkgs.length > 1 ? ' best' : '') + '">' +
        (p === best && pkgs.length > 1 ? '<span class="tag">Best value</span>' : '') +
        '<h3>' + pjEsc(p.name) + '</h3>' +
        '<p class="price">' + pjMoney(p.priceGhs) + '</p>' +
        '<p class="units"><strong>' + pjUnits(p.units) + '</strong> SMS units</p>' +
        '<p class="rate">' + pjRate(rate) + ' per unit</p>' +
        (p.description ? '<p class="desc">' + pjEsc(p.description) + '</p>' : '') +
        '</div>';
    });
    html += '</div>';
  }
  var tiers = (svc.effectiveTiers || []).slice().sort(function (a, b) { return a.minAmountGhs - b.minAmountGhs; });
  if (tiers.length) {
    html += '<h3 class="sub" id="custom">Top up any amount</h3>' +
      '<p>Prefer your own amount? You get the rate for the band your amount falls in. The more you top up, the lower the rate.</p>' +
      '<div class="tablewrap"><table><caption class="sr">Rates for custom amounts</caption><thead><tr><th scope="col">Amount</th><th scope="col">Rate per unit</th><th scope="col">Example</th></tr></thead><tbody>';
    tiers.forEach(function (t, i) {
      var next = tiers[i + 1];
      var from = Math.max(t.minAmountGhs, svc.minCustomAmountGhs || 0);
      var range = next ? pjMoney(from) + ' – ' + pjMoney(next.minAmountGhs - 0.01) : pjMoney(from) + ' and above';
      var sample = next ? Math.max(from, Math.min(next.minAmountGhs - 0.01, Math.ceil(from) || 1)) : from;
      // Same integer maths as the server (smsTiers.ts): package bands use the
      // package's exact units/price, custom bands the configured rate.
      var pkg = t.packageId ? (svc.packages || []).filter(function (p) { return p.id === t.packageId; })[0] : null;
      var pesewas = Math.round(sample * 100);
      var units = pkg
        ? Math.floor((pesewas * pkg.units) / Math.round(pkg.priceGhs * 100))
        : Math.floor((pesewas * 10000) / Math.round(t.rateGhs * 1000000));
      html += '<tr><td>' + range + '</td><td>' + pjRate(t.rateGhs) + '</td><td>' + pjMoney(sample) + ' → ' + pjUnits(units) + ' units</td></tr>';
    });
    html += '</tbody></table></div>';
    var limits = [];
    if (svc.minCustomAmountGhs) limits.push('minimum ' + pjMoney(svc.minCustomAmountGhs));
    if (svc.maxCustomAmountGhs) limits.push('maximum ' + pjMoney(svc.maxCustomAmountGhs) + ' per payment');
    if (limits.length) html += '<p class="small">Custom amounts: ' + limits.join(', ') + '.</p>';
  }
  return html;
}

/** Data bundle prices per network. `catalog` = GET /public/data/bundles body. */
export function pjRenderData(catalog) {
  var bundles = (catalog && catalog.bundles) || [];
  if (!bundles.length) return '<p class="note">No data bundles are on sale right now. Please check back soon.</p>';
  var order = ['MTN', 'Telecel', 'AirtelTigo'];
  var nets = (catalog.networks || []).slice().sort(function (a, b) {
    var ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  var html = '';
  if (catalog.checkoutEnabled === false) {
    html += '<p class="note">' + pjEsc(catalog.checkoutMessage || 'Data purchases are paused for a moment. Please try again later.') + '</p>';
  }
  html += '<div class="nets">';
  nets.forEach(function (n) {
    var list = bundles.filter(function (b) { return (b.networkKey || b.network) === n; })
      .sort(function (a, b) { return (a.displayOrder || 0) - (b.displayOrder || 0) || a.sellPriceGhs - b.sellPriceGhs; });
    if (!list.length) return;
    var id = 'net-' + String(n).toLowerCase().replace(/[^a-z0-9]+/g, '');
    html += '<section class="net" aria-labelledby="' + id + '"><h3 id="' + id + '">' + pjEsc(n) + '</h3>' +
      '<table><thead><tr><th scope="col">Bundle</th><th scope="col">Price</th></tr></thead><tbody>';
    list.forEach(function (b) {
      html += '<tr><td>' + pjEsc(b.size) + '</td><td>' + pjMoney(b.sellPriceGhs) + '</td></tr>';
    });
    html += '</tbody></table></section>';
  });
  html += '</div>';
  return html;
}

/**
 * Home page "Prices from" cards. `sms` = GET /v1/pricing body,
 * `catalog` = GET /public/data/bundles body (either may be null).
 */
export function pjRenderSummary(sms, catalog) {
  var cards = '';
  var svc = sms && sms.services && sms.services.filter(function (s) { return s.service === 'sms'; })[0];
  if (svc && svc.active !== false) {
    var rates = [];
    (svc.packages || []).forEach(function (p) { if (p.active !== false && p.units > 0) rates.push(p.effectiveRate || p.priceGhs / p.units); });
    (svc.effectiveTiers || []).forEach(function (t) { if (t.rateGhs > 0) rates.push(t.rateGhs); });
    var pkgs = (svc.packages || []).filter(function (p) { return p.active !== false; });
    var cheapest = pkgs.reduce(function (m, p) { return !m || p.priceGhs < m.priceGhs ? p : m; }, null);
    if (rates.length) {
      cards += '<div class="card"><h3>Bulk SMS</h3><p class="price">' + pjRate(Math.min.apply(null, rates)) + '</p><p class="rate">lowest rate per SMS unit</p>' +
        (cheapest ? '<p class="desc">Packages from ' + pjMoney(cheapest.priceGhs) + ' (' + pjUnits(cheapest.units) + ' units). Units never expire.</p>' : '') + '</div>';
    }
  }
  var bundles = (catalog && catalog.bundles) || [];
  if (bundles.length) {
    var nets = {};
    bundles.forEach(function (b) {
      var n = b.networkKey || b.network;
      if (!nets[n] || b.sellPriceGhs < nets[n].sellPriceGhs) nets[n] = b;
    });
    var order = ['MTN', 'Telecel', 'AirtelTigo'];
    Object.keys(nets).sort(function (a, b) { var ia = order.indexOf(a), ib = order.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); }).forEach(function (n) {
      var b = nets[n];
      cards += '<div class="card"><h3>' + pjEsc(n) + ' data</h3><p class="price">' + pjMoney(b.sellPriceGhs) + '</p><p class="rate">from, for ' + pjEsc(b.size) + '</p><p class="desc"><a href="/data">Buy ' + pjEsc(n) + ' data</a></p></div>';
    });
  }
  if (!cards) return '<p class="note">See current prices on the <a href="/pricing">pricing page</a>.</p>';
  return '<div class="cards">' + cards + '</div>';
}

/** Functions inlined into the page for the browser fallback. */
export const PRICING_RENDER_FUNCTIONS = [pjEsc, pjMoney, pjRate, pjUnits, pjRenderSms, pjRenderData, pjRenderSummary];

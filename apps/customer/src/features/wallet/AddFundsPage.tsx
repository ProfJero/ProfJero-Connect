import { OffersOptIn, offersPayload } from '../../components/checkout/OffersOptIn';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PromoCodeField, SalePrice, type AppliedPromo, type PromoItem, OfferLabel } from '../../components/ui/PromoCodeField';
import { offerFor, smsSale, usePromoStanding, usePublicPromotions } from '../../lib/promotions';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Lock, ArrowRight, Info, Check, Package, ShieldCheck, Receipt } from 'lucide-react';
import {
  PaymentMethodSelector,
  type PaymentMethod,
} from '../../components/add-funds/PaymentMethodSelector';
import { RecentPayments } from '../../components/add-funds/RecentPayments';
import { ErrorState, Notice, SkeletonRows, Spinner } from '../../components/ui/States';
import { inputClass } from '../../components/ui/buttons';
import { api, errorMessage, newIdempotencyKey } from '../../lib/api';
import { classifyGateway, openCheckout, preloadCheckout, type PaymentCheck } from '../../lib/paystack';
import { StillConfirming } from '../../components/checkout/StillConfirming';
import { useApi } from '../../lib/useApi';
import { usePlatformConfig, useWallet } from '../../lib/account';
import { formatGhs } from '../../lib/format';
import { cn } from '../../lib/utils';
import type { CustomerPayment, PricingCatalog, PricingPackage } from '../../lib/types';
import { buildSmsTiers, quoteSmsByAmount } from '@profjero/shared/sms-tiers';

type Selection = { kind: 'package'; pkg: PricingPackage } | { kind: 'custom' };

/**
 * CP3 — buy units. Prices always come from the live pricing catalog
 * (GET /v1/pricing); nothing here is hardcoded (customer-platform.md §8).
 * The wallet is credited by the payment webhook after checkout, never by
 * this page.
 */
export function AddFundsPage() {
  const pricing = useApi<PricingCatalog>('/v1/pricing');
  const { data: wallet } = useWallet();
  const { topupsEnabled, topupsDisabledMessage } = usePlatformConfig();
  const sms = pricing.data?.services.find((s) => s.service === 'sms') ?? null;
  const packages = useMemo(
    () => [...(sms?.packages ?? [])].sort((a, b) => a.displayOrder - b.displayOrder || a.priceGhs - b.priceGhs),
    [sms],
  );
  // Same tier maths as the server (which re-prices every checkout).
  // The public catalogue lists only packages on sale.
  const tiers = useMemo(() => (sms ? buildSmsTiers(sms, sms.packages.map((p) => ({ ...p, active: true }))) : []), [sms]);
  const customAvailable = tiers.length > 0;

  // ?package=<id> or ?amount=<GH₵> (links from the public home page) pre-select a choice.
  const [params] = useSearchParams();
  const wantedPackage = params.get('package');
  const wantedAmount = params.get('amount');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [customGhs, setCustomGhs] = useState(() => (wantedAmount && /^\d{1,6}(\.\d{1,2})?$/.test(wantedAmount) ? wantedAmount : ''));
  const [method, setMethod] = useState<PaymentMethod['id']>('mobile_money');
  const [submitting, setSubmitting] = useState(false);
  // The offers box always starts unticked.
  const [offers, setOffers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per (selection, method). Retrying after an error reuses it, so a
  // double click can never open two checkouts for the same intent.
  const keyRef = useRef<{ intent: string; key: string } | null>(null);

  // Default to the first package once the catalog loads.
  const linkedPkg = wantedPackage ? packages.find((p) => p.id === wantedPackage) : undefined;
  const active: Selection | null =
    selection ??
    (linkedPkg
      ? { kind: 'package', pkg: linkedPkg }
      : customGhs && !wantedPackage && wantedAmount
        ? { kind: 'custom' }
        : packages[0]
          ? { kind: 'package', pkg: packages[0] }
          : null);

  const custom = useMemo(() => {
    if (!sms || customGhs.trim() === '') return null;
    const q = quoteSmsByAmount(sms, tiers, Number(customGhs));
    return q.ok
      ? { units: q.units, price: q.amountGhs, rate: q.tier.rateGhs, tierLabel: q.tier.label, problem: null }
      : { units: 0, price: 0, rate: 0, tierLabel: '', problem: q.error };
  }, [customGhs, sms, tiers]);

  const summary =
    active?.kind === 'package'
      ? { name: active.pkg.name, units: active.pkg.units, price: active.pkg.priceGhs }
      : custom && !custom.problem
        ? { name: `Custom amount (${custom.tierLabel})`, units: custom.units, price: custom.price }
        : null;

  // Offers: a live sale, or a code if it's better. The server works it out again at checkout.
  const { sales, codesAvailable } = usePublicPromotions();
  const standing = usePromoStanding(true);
  const rawSale = summary ? smsSale(sales, summary.price, summary.units) : null;
  // An offer this customer can't have (new customers only, limit reached): the normal price, with a label.
  const offer = offerFor(rawSale ? { ...rawSale, newCustomersOnly: sales.find((x) => x.id === rawSale.promotionId)?.newCustomersOnly } : null, standing);
  const sale = offer.sale;
  const [promo, setPromo] = useState<AppliedPromo | null>(null);
  const promoItem: PromoItem | null = !summary || !active ? null : active.kind === 'package' ? { service: 'sms', packageId: active.pkg.id } : { service: 'sms', amountGhs: summary.price };
  const promoFor = JSON.stringify(promoItem);
  const [promoKey, setPromoKey] = useState(promoFor);
  if (promoKey !== promoFor) {
    setPromoKey(promoFor);
    setPromo(null);
  }
  const salePriceGhs = sale ? sale.pricePesewas / 100 : summary?.price ?? 0;
  const codeBetter = promo && (promo.priceGhs < salePriceGhs || (promo.priceGhs === salePriceGhs && promo.bonusUnits > (sale?.bonusUnits ?? 0)));
  const payGhs = codeBetter ? promo.priceGhs : salePriceGhs;
  const bonusUnits = codeBetter ? promo.bonusUnits : sale?.bonusUnits ?? 0;

  // Warm the payment script so the secure window opens instantly.
  useEffect(() => preloadCheckout(), []);

  const navigate = useNavigate();
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  /** What the customer sees for that payment: the short reference when there is one. */
  const [unconfirmedRef, setUnconfirmedRef] = useState<string | null>(null);
  /** Our server verifies this one payment with the gateway and credits the wallet once. */
  const checkTopup = useCallback(async (reference: string): Promise<PaymentCheck> => {
    const r = await api.post<{ payment: CustomerPayment; walletCredited: boolean; gatewayStatus?: string | null }>(`/customer/payments/${encodeURIComponent(reference)}/verify`, {});
    if (r.walletCredited || r.payment.status === 'success') return 'paid';
    if (r.payment.status === 'failed') return 'failed';
    return classifyGateway(r.gatewayStatus);
  }, []);
  const checkUnconfirmed = useCallback(() => checkTopup(unconfirmed ?? ''), [checkTopup, unconfirmed]);
  const handleContinue = async () => {
    if (!summary || !active) return;
    const intent = JSON.stringify([active.kind === 'package' ? active.pkg.id : summary.price, method]);
    if (keyRef.current?.intent !== intent) {
      keyRef.current = { intent, key: newIdempotencyKey('topup') };
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.post<{ payment: CustomerPayment; checkoutUrl: string; accessCode?: string | null }>(
        '/customer/payments',
        active.kind === 'package'
          ? { packageId: active.pkg.id, method, ...(promo ? { promoCode: promo.code } : {}), expectedPricePesewas: Math.round(payGhs * 100), ...offersPayload(offers) }
          : { amountGhs: summary.price, method, ...(promo ? { promoCode: promo.code } : {}), expectedPricePesewas: Math.round(payGhs * 100), ...offersPayload(offers) },
        { idempotencyKey: keyRef.current.key },
      );
      const reference = res.payment.reference;
      const outcome = await openCheckout(res.accessCode, res.checkoutUrl, { item: `${summary.units.toLocaleString('en-US')} SMS units` }, { check: () => checkTopup(reference) });
      if (outcome === 'paid') {
        navigate(`/wallet/add-funds/complete?reference=${encodeURIComponent(reference)}`);
      } else if (outcome === 'unconfirmed') {
        setSubmitting(false);
        setUnconfirmed(reference);
        setUnconfirmedRef(res.payment.ref ?? null);
      } else if (outcome === 'closed') {
        setSubmitting(false);
      }
    } catch (err) {
      setError(errorMessage(err));
      setSubmitting(false);
    }
  };

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 flex-1">
      <div className="max-w-6xl mx-auto">
        <div className="mb-6">
          <div className="flex items-center gap-2">
            <Link
              to="/wallet"
              className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition text-[#1764e0] dark:text-blue-400 shrink-0"
              aria-label="Go back"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={2.5} />
            </Link>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Add Funds
            </h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 ml-7">
            Buy units for your wallet. 1 unit sends one SMS page to one recipient.
          </p>
        </div>

        {!topupsEnabled && (
          <Notice tone="warning" className="mb-6">
            {topupsDisabledMessage ?? 'Top-ups are temporarily unavailable. Please try again later.'}
          </Notice>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          <div className="lg:col-span-7 space-y-7">
            {/* Step 1: package */}
            <section>
              <StepHeader step={1} title="Choose units" subtitle="Bigger packages cost less per unit." />
              {pricing.loading && !pricing.data ? (
                <SkeletonRows rows={4} className="p-0" />
              ) : pricing.error ? (
                <ErrorState error={pricing.error} onRetry={pricing.refresh} className="m-0" />
              ) : packages.length === 0 && !customAvailable ? (
                <Notice tone="warning">
                  Unit purchases are temporarily unavailable. Please check back shortly.
                </Notice>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {packages.map((pkg) => {
                    const isActive = active?.kind === 'package' && active.pkg.id === pkg.id;
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        onClick={() => setSelection({ kind: 'package', pkg })}
                        className={cn(
                          'relative text-left rounded-xl p-3.5 border transition',
                          isActive
                            ? 'border-2 border-[#1a6cf0] bg-blue-50/40 dark:bg-blue-500/10'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 shadow-xs',
                        )}
                      >
                        {isActive && (
                          <span className="absolute top-2.5 right-2.5 w-4 h-4 rounded-full bg-[#1a6cf0] text-white flex items-center justify-center">
                            <Check className="w-2.5 h-2.5" strokeWidth={3} />
                          </span>
                        )}
                        <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{pkg.name}</div>
                        <div className="text-base font-extrabold text-slate-900 dark:text-slate-100 mt-1">
                          {pkg.units.toLocaleString()} <span className="text-xs font-semibold text-slate-500">units</span>
                        </div>
                        <div className="text-xs font-bold text-[#1764e0] dark:text-blue-400 mt-0.5">{formatGhs(pkg.priceGhs)}</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-500 mt-1">
                          GH₵{pkg.effectiveRate.toFixed(4)} / unit
                        </div>
                      </button>
                    );
                  })}

                  {customAvailable && (
                    <button
                      type="button"
                      onClick={() => setSelection({ kind: 'custom' })}
                      className={cn(
                        'text-left rounded-xl p-3.5 border transition',
                        active?.kind === 'custom'
                          ? 'border-2 border-[#1a6cf0] bg-blue-50/40 dark:bg-blue-500/10'
                          : 'border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-slate-400',
                      )}
                    >
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Custom</div>
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1">Enter an amount</div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-500 mt-1">
                        From GH₵{tiers[tiers.length - 1].rateGhs.toFixed(4)} / unit
                      </div>
                    </button>
                  )}
                </div>
              )}

              {active?.kind === 'custom' && sms && customAvailable && (
                <div className="mt-4">
                  <label htmlFor="custom-amount" className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Amount (GH₵)
                  </label>
                  <input
                    id="custom-amount"
                    type="number"
                    inputMode="decimal"
                    min={sms.minCustomAmountGhs}
                    {...(sms.maxCustomAmountGhs !== null ? { max: sms.maxCustomAmountGhs } : {})}
                    step="0.01"
                    value={customGhs}
                    onChange={(e) => setCustomGhs(e.target.value)}
                    placeholder="e.g. 30"
                    aria-describedby="custom-quote custom-tiers"
                    className={cn(inputClass, 'text-sm py-2.5 max-w-xs')}
                  />
                  <p
                    id="custom-quote"
                    aria-live="polite"
                    className={cn('text-[11px] mt-1.5', custom?.problem ? 'text-rose-600 dark:text-rose-400' : 'text-slate-600 dark:text-slate-300')}
                  >
                    {!custom
                      ? `Minimum ${formatGhs(sms.minCustomAmountGhs)}. Larger amounts get a lower rate.`
                      : custom.problem ?? (
                          <>
                            You'll get <strong>{custom.units.toLocaleString()} units</strong> for {formatGhs(custom.price)} ·
                            GH₵{custom.rate.toFixed(4)}/unit · {custom.tierLabel}
                          </>
                        )}
                  </p>
                  <details id="custom-tiers" className="mt-2 text-[11px] text-slate-600 dark:text-slate-400">
                    <summary className="cursor-pointer font-semibold text-[#1764e0] dark:text-blue-400">How custom amounts are priced</summary>
                    <ul className="mt-1.5 space-y-0.5">
                      {tiers.map((t, i) => (
                        <li key={t.minAmountPesewas}>
                          {i + 1 < tiers.length
                            ? `${formatGhs(t.minAmountGhs)} – ${formatGhs(tiers[i + 1].minAmountGhs - 0.01)}`
                            : `${formatGhs(t.minAmountGhs)} and above`}
                          : GH₵{t.rateGhs.toFixed(4)}/unit ({t.label})
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}
            </section>

            <PaymentMethodSelector selected={method} onSelect={setMethod} />
            <OffersOptIn className="mt-4" checked={offers} onChange={setOffers} />

            <div className="bg-sky-50/70 dark:bg-blue-500/10 border border-sky-100 dark:border-blue-500/20 rounded-xl p-3.5 flex items-start gap-3">
              <Info className="w-4 h-4 text-[#1764e0] dark:text-blue-400 shrink-0 mt-0.5" strokeWidth={2} />
              <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                <span className="font-bold text-slate-900 dark:text-slate-100">How it works: </span>
                you'll complete payment on our secure checkout page, then return here. Units are added
                as soon as the payment is confirmed — usually within a minute.
              </div>
            </div>

            {error && <Notice tone="error">{error}</Notice>}
            {unconfirmed && (
              <StillConfirming
                reference={unconfirmedRef ?? unconfirmed}
                check={checkUnconfirmed}
                onPaid={() => navigate(`/wallet/add-funds/complete?reference=${encodeURIComponent(unconfirmed)}`)}
                ordersHref="/transactions"
                ordersLabel="your payments"
              />
            )}

            <button
              onClick={handleContinue}
              disabled={!summary || submitting || !topupsEnabled}
              className="w-full bg-[#1a6cf0] hover:bg-[#155cd0] text-white font-semibold py-3 rounded-xl flex items-center justify-center gap-2 shadow-xs transition text-xs tracking-wide disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Spinner />
                  <span>Opening secure checkout…</span>
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>{summary ? `Pay ${formatGhs(payGhs)}` : 'Continue to Payment'}</span>
                  <ArrowRight className="w-3.5 h-3.5 ml-0.5" strokeWidth={2} />
                </>
              )}
            </button>
          </div>

          <div className="lg:col-span-5 space-y-5">
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs p-5">
              <div className="flex items-center gap-2 mb-4">
                <Receipt className="w-4 h-4 text-[#1764e0] dark:text-blue-400" strokeWidth={2} />
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Order Summary</h3>
              </div>
              {summary ? (
                <dl className="space-y-2.5 text-xs">
                  <Row label="Package" value={summary.name} />
                  <Row label="Units" value={bonusUnits ? `${summary.units.toLocaleString()} + ${bonusUnits.toLocaleString()} bonus` : summary.units.toLocaleString()} />
                  <Row label="Payment method" value={method === 'card' ? 'Card' : 'Mobile Money'} />
                  {wallet && (
                    <Row
                      label="Balance after top-up"
                      value={`${(wallet.availableUnits + summary.units + bonusUnits).toLocaleString()} units`}
                    />
                  )}
                  <div className="pt-3 mt-1 border-t border-slate-100 dark:border-slate-800 flex justify-between items-baseline">
                    <dt className="text-xs font-semibold text-slate-700 dark:text-slate-300">Total</dt>
                    <dd className="text-lg font-extrabold text-slate-900 dark:text-slate-100" data-testid="topup-total"><SalePrice priceGhs={payGhs} wasGhs={payGhs < summary.price ? summary.price : null} /></dd>
                  </div>
                  {sale && !codeBetter && (sale.discountPesewas > 0 || sale.bonusUnits > 0) && (
                    <p className="text-right text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      {sale.badge ?? 'Offer'}: {sale.discountPesewas > 0 ? `you save ${formatGhs(sale.discountPesewas / 100)}` : `${sale.bonusUnits.toLocaleString()} bonus units`}
                    </p>
                  )}
                  {offer.label && !codeBetter && (
                    <p className="text-right text-[11px] text-slate-600 dark:text-slate-300" data-testid="offer-note">
                      <OfferLabel label={offer.label} blocked={offer.blocked} className="mr-1.5" />
                      {offer.blocked ? 'This offer is not available to you, so the normal price applies.' : 'If you have bought before, the normal price applies.'}
                    </p>
                  )}
                </dl>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <Package className="w-4 h-4" strokeWidth={2} />
                  Choose a package or enter an amount.
                </p>
              )}
              {codesAvailable && summary && <PromoCodeField item={promoItem} applied={promo} onChange={setPromo} />}
              <div className="mt-4 flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={2} />
                <span>Payments are processed by a PCI-DSS compliant payment partner. We never see your card or wallet PIN.</span>
              </div>
            </div>

            <RecentPayments />
          </div>
        </div>
      </div>
    </main>
  );
}

function StepHeader({ step, title, subtitle }: { step: number; title: string; subtitle: string }) {
  return (
    <div className="flex items-start gap-3 mb-3.5">
      <span className="w-6 h-6 rounded-full bg-[#1a6cf0] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
        {step}
      </span>
      <div>
        <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 leading-snug">{title}</h2>
        <p className="text-xs text-slate-500 dark:text-slate-500">{subtitle}</p>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="font-semibold text-slate-800 dark:text-slate-100 text-right">{value}</dd>
    </div>
  );
}

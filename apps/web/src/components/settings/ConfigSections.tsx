import { useState, type FormEvent } from 'react';
import type {
  GeneralSettings,
  NotificationSettings,
  PaymentSettings,
  SecuritySettings,
  ServiceBadge,
  ServiceBadgeKind,
  ServiceSettings,
  SmsSettings,
  AppearanceSettings,
  ThemeId,
} from '@profjero/shared';
import { serviceBadgeLabel, THEME_IDS, THEMES, EID_ESTIMATES, activeTheme, themeWindow } from '@profjero/shared';
import { Field, SaveBar, SectionCard, Toggle, inputCls, useDraft } from './fields';
import { ContentRulesEditor } from './ContentRulesEditor';
import type { SaveMessage } from './useSettings';

interface SectionProps<T> {
  value: T;
  canEdit: boolean;
  saving: boolean;
  onSave: (v: T) => Promise<SaveMessage>;
  updated: string | null;
}

function useSection<T>(props: SectionProps<T>) {
  const draft = useDraft(props.value);
  const [message, setMessage] = useState<SaveMessage | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const result = await props.onSave(draft.value);
    setMessage(result);
    if (result.tone === 'success') draft.reset();
  };
  return { draft, message, submit };
}

function Updated({ at }: { at: string | null }) {
  if (!at) return <p className="text-[11px] text-slate-500 mb-4">Using defaults — never changed.</p>;
  return <p className="text-[11px] text-slate-500 mb-4">Last changed {new Date(at).toLocaleString()}.</p>;
}

/** Number input bound to an int or null ("" = null when nullable). */
function NumberInput({
  id,
  value,
  onChange,
  nullable,
  min,
  max,
  disabled,
  placeholder,
}: {
  id: string;
  value: number | null;
  onChange: (v: number | null) => void;
  nullable?: boolean;
  min?: number;
  max?: number;
  disabled?: boolean;
  placeholder?: string;
}) {
  return (
    <input
      id={id}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      disabled={disabled}
      placeholder={placeholder}
      value={value ?? ''}
      onChange={(e) => {
        const raw = e.target.value;
        if (raw === '') return onChange(nullable ? null : (min ?? 0));
        const n = Math.trunc(Number(raw));
        if (Number.isFinite(n)) onChange(n);
      }}
      className={inputCls}
    />
  );
}

// ─────────────────────────────────────────────────────────────────────

export function GeneralSection(props: SectionProps<GeneralSettings>) {
  const { draft, message, submit } = useSection(props);
  const v = draft.value;
  const ro = !props.canEdit;
  return (
    <SectionCard title="General" description="Platform identity and the support contact customers see." readOnly={ro}>
      <Updated at={props.updated} />
      <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field label="Platform name" htmlFor="g-name" hint="Shown in the customer app and in emails.">
          <input id="g-name" required maxLength={60} disabled={ro} value={v.platformName} onChange={(e) => draft.set('platformName', e.target.value)} className={inputCls} />
        </Field>
        <Field label="Time zone" htmlFor="g-tz" hint="IANA name, e.g. Africa/Accra. Used for daily report boundaries.">
          <input id="g-tz" required maxLength={60} disabled={ro} value={v.timezone} onChange={(e) => draft.set('timezone', e.target.value)} className={inputCls} list="tz-list" />
          <datalist id="tz-list">
            {['Africa/Accra', 'Africa/Lagos', 'Africa/Nairobi', 'Europe/London', 'UTC'].map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </Field>
        <Field label="Support email" htmlFor="g-email" hint="Customers see a “Contact support” button with this address.">
          <input id="g-email" type="email" maxLength={200} disabled={ro} value={v.supportEmail ?? ''} onChange={(e) => draft.set('supportEmail', e.target.value.trim() || null)} className={inputCls} placeholder="support@yourdomain.com" />
        </Field>
        <Field label="Support phone" htmlFor="g-phone" hint="The business contact number everywhere: both websites (footer, About, Terms, Privacy, search-engine data), the customer app and the WhatsApp link (unless set below).">
          <input id="g-phone" type="tel" maxLength={30} disabled={ro} value={v.supportPhone ?? ''} onChange={(e) => draft.set('supportPhone', e.target.value.trim() || null)} className={inputCls} placeholder="+233 …" />
        </Field>
        <Field label="Registered business name" htmlFor="g-legal" hint="Shown with the platform name as the trading name, e.g. “ProfJero Digital Studio (trading as ProfJero Connect)”, on the Terms, Privacy Policy and site footer.">
          <input id="g-legal" required maxLength={120} disabled={ro} value={v.legalName ?? ''} onChange={(e) => draft.set('legalName', e.target.value)} className={inputCls} placeholder="ProfJero Digital Studio" />
        </Field>
        <Field label="Business registration number" htmlFor="g-reg" hint="Leave empty until you have it. Once set, it appears automatically on the Terms, Privacy Policy and site footer.">
          <input id="g-reg" maxLength={60} disabled={ro} value={v.registrationNumber ?? ''} onChange={(e) => draft.set('registrationNumber', e.target.value.trim() || null)} className={inputCls} placeholder="Not registered yet" />
        </Field>
        <div className="md:col-span-2">
          <Field label="Business address" htmlFor="g-addr">
            <input id="g-addr" maxLength={200} disabled={ro} value={v.address ?? ''} onChange={(e) => draft.set('address', e.target.value.trim() || null)} className={inputCls} />
          </Field>
        </div>
        <div className="md:col-span-2 border-t border-slate-200 pt-4 mt-1">
          <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wide">Public home page</h3>
        </div>
        <Field label="WhatsApp number" htmlFor="g-wa" hint="For the “Chat on WhatsApp” links (home and About pages). Leave empty to use the support phone.">
          <input id="g-wa" type="tel" maxLength={30} disabled={ro} value={v.whatsappNumber ?? ''} onChange={(e) => draft.set('whatsappNumber', e.target.value.trim() || null)} className={inputCls} placeholder="Same as support phone" />
        </Field>
        <Field label="WhatsApp Channel link" htmlFor="g-wach" hint="Shown as “Follow our WhatsApp Channel” on the customer dashboard, receipts once paid, the home page and the footer. Leave empty to hide it everywhere.">
          <input id="g-wach" type="url" inputMode="url" maxLength={200} disabled={ro} value={v.whatsappChannelUrl ?? ''} onChange={(e) => draft.set('whatsappChannelUrl', e.target.value.trim() || null)} className={inputCls} placeholder="https://whatsapp.com/channel/…" />
        </Field>
        <div>
          <Toggle
            id="g-stats"
            label="Show delivery numbers"
            description="Adds a strip with the real number of SMS and data bundles delivered, counted from the database. Turn it on once the numbers look credible."
            checked={Boolean(v.homeShowStats)}
            disabled={ro}
            onChange={(on) => draft.set('homeShowStats', on)}
          />
        </div>
        <div className="md:col-span-2">
          <TestimonialsEditor value={v.homeTestimonials ?? []} disabled={ro} onChange={(list) => draft.set('homeTestimonials', list)} />
        </div>
        <div className="md:col-span-2">
          <SaveBar dirty={draft.dirty} saving={props.saving} onReset={draft.reset} message={message} disabled={ro} />
        </div>
      </form>
    </SectionCard>
  );
}

export function SmsSection(props: SectionProps<SmsSettings>) {
  const { draft, message, submit } = useSection(props);
  const v = draft.value;
  const ro = !props.canEdit;
  return (
    <SectionCard title="SMS" description="Defaults for customer accounts and sending." readOnly={ro}>
      <Updated at={props.updated} />
      <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field label="Welcome credit (units)" htmlFor="s-starter" hint="Credited once to every new customer signup. 0 turns it off.">
          <NumberInput id="s-starter" min={0} max={1000} disabled={ro} value={v.starterUnits} onChange={(n) => draft.set('starterUnits', n ?? 0)} />
        </Field>
        <Field label="Default low-balance alert (units)" htmlFor="s-thresh" hint="Given to new customer wallets. Leave empty for no default alert.">
          <NumberInput id="s-thresh" nullable min={1} disabled={ro} value={v.defaultLowBalanceThreshold} onChange={(n) => draft.set('defaultLowBalanceThreshold', n)} placeholder="Off" />
        </Field>
        <Field label="Max recipients per customer send" htmlFor="s-max" hint="Between 1 and 10,000. Larger lists are rejected before any units are reserved. Big sends are delivered in the background.">
          <NumberInput id="s-max" min={1} max={10000} disabled={ro} value={v.maxRecipientsPerSend} onChange={(n) => draft.set('maxRecipientsPerSend', n ?? 1)} />
        </Field>
        <Field label="Manual review time (shown to customers)" htmlFor="s-sla" hint={<>Completes the sentence “usually takes <em>…</em>”.</>}>
          <input id="s-sla" required maxLength={80} disabled={ro} value={v.senderIdReviewSla} onChange={(e) => draft.set('senderIdReviewSla', e.target.value)} className={inputCls} />
        </Field>
        <Field label="Sender IDs per account" htmlFor="s-maxsid" hint="Most Sender IDs (approved + waiting) one account may hold. Leave empty for no limit. You can give an account its own limit on its project page. House names you assign don't count.">
          <NumberInput id="s-maxsid" nullable min={1} max={1000} disabled={ro} value={v.maxSenderIdsPerAccount ?? null} onChange={(n) => draft.set('maxSenderIdsPerAccount', n)} placeholder="No limit" />
        </Field>
        <Field label="Check delivery after (minutes without a receipt)" htmlFor="s-poll" hint="A background job asks the SMS provider about messages still waiting this long for a delivery receipt (5–1440).">
          <NumberInput id="s-poll" min={5} max={1440} disabled={ro} value={v.receiptPollAfterMinutes ?? 30} onChange={(n) => draft.set('receiptPollAfterMinutes', n ?? 30)} />
        </Field>
        <div className="md:col-span-2">
          <Toggle
            id="s-auto"
            label="Approve Sender IDs automatically"
            description="Names that pass the automatic check (format, government and brand names, look-alikes, generic words, description) are approved instantly. Anything doubtful still comes to you. Our SMS provider verifies each name with the networks on its first send."
            checked={v.senderIdAutoApproval}
            disabled={ro}
            onChange={(b) => draft.set('senderIdAutoApproval', b)}
          />
        </div>
        <div className="md:col-span-2 pt-3 border-t border-slate-100">
          <ContentRulesEditor rules={v.contentRules ?? []} disabled={ro} onChange={(r) => draft.set('contentRules', r)} />
        </div>
        <div className="md:col-span-2">
          <SaveBar dirty={draft.dirty} saving={props.saving} onReset={draft.reset} message={message} disabled={ro} />
        </div>
      </form>
    </SectionCard>
  );
}

export function PaymentsSection(props: SectionProps<PaymentSettings>) {
  const { draft, message, submit } = useSection(props);
  const v = draft.value;
  const ro = !props.canEdit;
  return (
    <SectionCard title="Payments" description="Customer self-service top-ups. Prices live on the Pricing page." readOnly={ro}>
      <Updated at={props.updated} />
      <form onSubmit={submit} className="space-y-3">
        <Toggle
          id="p-enabled"
          label="Customer top-ups enabled"
          description="Turn off to pause Add Funds (e.g. during a gateway incident). Webhooks for payments already in progress still credit wallets."
          checked={v.customerTopupsEnabled}
          disabled={ro}
          onChange={(b) => draft.set('customerTopupsEnabled', b)}
        />
        <Field label="Message while top-ups are paused" htmlFor="p-msg">
          <input id="p-msg" maxLength={200} disabled={ro} value={v.topupsDisabledMessage ?? ''} onChange={(e) => draft.set('topupsDisabledMessage', e.target.value.trim() || null)} className={inputCls} placeholder="Top-ups are temporarily unavailable. Please try again later." />
        </Field>
        <div className="pt-3 mt-1 border-t border-slate-100">
          <h4 className="text-xs font-bold text-slate-900">Charges and fees</h4>
          <p className="text-[11px] text-slate-600 mt-0.5">The service charge is added to what customers pay on the payment page only; prices in the apps never include it. The two fees are only used to work out your real profit.</p>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <PercentField id="p-svc" label="Service charge (customers)" hint="Data and SMS top-ups. 0 = off." max={10} value={v.serviceChargePercent ?? 2} disabled={ro} onChange={(n) => draft.set('serviceChargePercent', n)} />
            <PercentField id="p-gw" label="Payment gateway fee" hint="Kept by the gateway per payment." max={10} value={v.gatewayFeePercent ?? 1.98} disabled={ro} onChange={(n) => draft.set('gatewayFeePercent', n)} />
            <PercentField id="p-dep" label="Data provider top-up fee" hint="Charged when you fund the provider wallet." max={20} value={v.providerDepositFeePercent ?? 3} disabled={ro} onChange={(n) => draft.set('providerDepositFeePercent', n)} />
          </div>
        </div>
        <div className="pt-3 mt-1 border-t border-slate-100">
          <h4 className="text-xs font-bold text-slate-900">Data orders that can't be delivered</h4>
          <p className="text-[11px] text-slate-600 mt-0.5">When the data provider's wallet is too low or its requests are stopped, a paid order is put on hold instead of being refunded. A rejection by the provider (invalid or ineligible number, for example) is final: refunded at once and never sent again. Held orders are refunded automatically when the hold time runs out.</p>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
            <Field label="Hold time before automatic refund (hours)" htmlFor="p-hold" hint="Counted from payment. 1–168 hours.">
              <NumberInput id="p-hold" min={1} max={168} disabled={ro} value={v.dataHoldHours ?? 24} onChange={(n) => draft.set('dataHoldHours', n ?? 24)} />
            </Field>
            <Toggle
              id="p-autoretry"
              label="Retry held orders automatically"
              description="Every 15 minutes, once the provider balance covers them, held orders are retried oldest first — within the limits below."
              checked={v.dataAutoRetryOnBalance ?? true}
              disabled={ro}
              onChange={(b) => draft.set('dataAutoRetryOnBalance', b)}
            />
          </div>
          <p className="text-xs font-semibold text-slate-900 mt-4">Protect the provider account</p>
          <p className="text-[11px] text-slate-600 mt-0.5">Limits on what is sent to the data provider. Retries of one order are at least 15 minutes apart (then 1 h, then 3 h), and a number the provider rejected gets nothing for 24 hours.</p>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
            <Field label="Retries per order" htmlFor="p-retries" hint="0–3. Only for temporary problems; rejections are never retried.">
              <NumberInput id="p-retries" min={0} max={3} disabled={ro} value={v.dataMaxRetries ?? 3} onChange={(n) => draft.set('dataMaxRetries', n ?? 3)} />
            </Field>
            <Field label="Provider requests per minute" htmlFor="p-rpm" hint="Now set for each provider on its card in Data providers (Max requests / min).">
              <p id="p-rpm" className="text-xs text-slate-700 py-2">Set per provider in <a href="/providers/data/providers" className="font-semibold text-[#1565c0] hover:underline">Data providers</a>.</p>
            </Field>
            <Field label="Stop after failures in a row" htmlFor="p-circuit" hint="Rejected or failed orders in a row before every request stops until you resume. 2–20.">
              <NumberInput id="p-circuit" min={2} max={20} disabled={ro} value={v.dataCircuitThreshold ?? 3} onChange={(n) => draft.set('dataCircuitThreshold', n ?? 3)} />
            </Field>
          </div>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
            <Toggle
              id="p-datapause"
              label="Pause data bundle sales"
              description="Customers can't start a data purchase. Orders already paid still finish. SMS top-ups are not affected."
              checked={v.dataSalesPaused ?? false}
              disabled={ro}
              onChange={(b) => draft.set('dataSalesPaused', b)}
            />
            <Field label="Message while data sales are paused" htmlFor="p-datapause-msg" hint="Blank: “Data purchases are temporarily paused. Please try again later.”">
              <input id="p-datapause-msg" type="text" maxLength={200} disabled={ro} value={v.dataSalesPausedMessage ?? ''}
                onChange={(e) => draft.set('dataSalesPausedMessage', e.target.value.trim() ? e.target.value : null)}
                className={inputCls} />
            </Field>
          </div>
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
            <Toggle
              id="p-night"
              label="Night-time delivery notice"
              description="Shown at data checkout, on the home page's quick buy and on the order page, only between these hours (Ghana time). Providers mostly deliver in working hours."
              checked={v.dataNightNoticeEnabled ?? true}
              disabled={ro}
              onChange={(b) => draft.set('dataNightNoticeEnabled', b)}
            />
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-[8rem_8rem_1fr] gap-3 items-start">
              <Field label="From" htmlFor="p-night-start" hint="24-hour, e.g. 22:00">
                <input id="p-night-start" type="time" required disabled={ro || v.dataNightNoticeEnabled === false} value={v.dataNightNoticeStart ?? '22:00'}
                  onChange={(e) => draft.set('dataNightNoticeStart', e.target.value)} className={inputCls} />
              </Field>
              <Field label="Until" htmlFor="p-night-end" hint="e.g. 06:00">
                <input id="p-night-end" type="time" required disabled={ro || v.dataNightNoticeEnabled === false} value={v.dataNightNoticeEnd ?? '06:00'}
                  onChange={(e) => draft.set('dataNightNoticeEnd', e.target.value)} className={inputCls} />
              </Field>
              <Field label="Notice wording" htmlFor="p-night-msg" hint="Up to 200 characters.">
                <input id="p-night-msg" type="text" required maxLength={200} disabled={ro || v.dataNightNoticeEnabled === false}
                  value={v.dataNightNoticeMessage ?? 'Orders placed late at night may be delivered in the morning.'}
                  onChange={(e) => draft.set('dataNightNoticeMessage', e.target.value)} className={inputCls} />
              </Field>
            </div>
          </div>
        </div>
        <SaveBar dirty={draft.dirty} saving={props.saving} onReset={draft.reset} message={message} disabled={ro} />
      </form>
    </SectionCard>
  );
}

function PercentField({ id, label, hint, value, max, disabled, onChange }: { id: string; label: string; hint: string; value: number; max: number; disabled: boolean; onChange: (n: number) => void }) {
  return (
    <Field label={label} htmlFor={id}>
      <div className="relative">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={0}
          max={max}
          step={0.01}
          disabled={disabled}
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => {
            const n = parseFloat(e.target.value);
            onChange(Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0);
          }}
          className={`${inputCls} pr-8 tabular-nums`}
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-600">%</span>
      </div>
      <p className="mt-1 text-[11px] text-slate-600">{hint}</p>
    </Field>
  );
}

export function NotificationsSection(props: SectionProps<NotificationSettings>) {
  const { draft, message, submit } = useSection(props);
  const v = draft.value;
  const ro = !props.canEdit;
  const [emailText, setEmailText] = useState<string | null>(null);
  const emails = emailText ?? v.adminAlertEmails.join(', ');
  return (
    <SectionCard title="Notifications" description="Operator emails for events that need attention. Requires email (Resend) to be configured — see System." readOnly={ro}>
      <Updated at={props.updated} />
      <form
        onSubmit={(e) => {
          setEmailText(null);
          void submit(e);
        }}
        className="space-y-3"
      >
        <Field label="Send admin alerts to" htmlFor="n-emails" hint="Comma-separated, up to 10 addresses.">
          <input
            id="n-emails"
            disabled={ro}
            value={emails}
            onChange={(e) => {
              setEmailText(e.target.value);
              draft.set('adminAlertEmails', e.target.value.split(/[,\s;]+/).map((x) => x.trim()).filter(Boolean));
            }}
            className={inputCls}
            placeholder="ops@yourdomain.com"
          />
        </Field>
        <div className="divide-y divide-slate-100">
          <Toggle id="n-sid" label="Sender ID needs review" description="When the automatic check holds a request back for you." checked={v.emailOnSenderIdRequest} disabled={ro} onChange={(b) => draft.set('emailOnSenderIdRequest', b)} />
          <Toggle id="n-cust" label="New customer signup" checked={v.emailOnNewCustomer} disabled={ro} onChange={(b) => draft.set('emailOnNewCustomer', b)} />
          <Toggle id="n-pay" label="Customer payment received" checked={v.emailOnPaymentReceived} disabled={ro} onChange={(b) => draft.set('emailOnPaymentReceived', b)} />
          <Toggle id="n-prov" label="Provider balance low" description="Checked every 15 minutes." checked={v.emailOnProviderLowBalance} disabled={ro} onChange={(b) => draft.set('emailOnProviderLowBalance', b)} />
          <Toggle id="n-inc" label="Incidents" description="Server-error spikes, abuse spikes and app crashes (Monitoring). At most once an hour each." checked={v.emailOnIncidents} disabled={ro} onChange={(b) => draft.set('emailOnIncidents', b)} />
          <Toggle id="n-held" label="Data order put on hold" description="A paid data order couldn't be delivered yet (provider balance low or delivery failed)." checked={v.emailOnDataOrderHeld ?? true} disabled={ro} onChange={(b) => draft.set('emailOnDataOrderHeld', b)} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="SMS alerts to (phone, optional)" htmlFor="n-phone" hint="Held data orders are also sent here by SMS, using our SMS provider.">
            <input id="n-phone" inputMode="tel" maxLength={20} disabled={ro} value={v.adminAlertPhone ?? ''} onChange={(e) => draft.set('adminAlertPhone', e.target.value.trim() || null)} className={inputCls} placeholder="e.g. 024 123 4567" />
          </Field>
          <Field label="SMS alert Sender ID" htmlFor="n-sender" hint="An approved Sender ID (e.g. PROFJERO). Both fields are needed for SMS alerts.">
            <input id="n-sender" maxLength={11} disabled={ro} value={v.adminAlertSenderId ?? ''} onChange={(e) => draft.set('adminAlertSenderId', e.target.value.trim() || null)} className={inputCls} placeholder="PROFJERO" />
          </Field>
        </div>
        <Field label="Provider low-balance level (credits)" htmlFor="n-provlow" hint="Raises a bell alert (and email, if on) when provider credits drop below this. Empty = off.">
          <NumberInput id="n-provlow" nullable min={0} disabled={ro} value={v.providerLowBalanceCredits} onChange={(n) => draft.set('providerLowBalanceCredits', n)} placeholder="Off" />
        </Field>
        <SaveBar dirty={draft.dirty} saving={props.saving} onReset={() => { draft.reset(); setEmailText(null); }} message={message} disabled={ro} />
      </form>
    </SectionCard>
  );
}

export function SecuritySection(props: SectionProps<SecuritySettings>) {
  const { draft, message, submit } = useSection(props);
  const v = draft.value;
  const ro = !props.canEdit;
  return (
    <SectionCard title="Security" description="Customer access and abuse limits. Super admins only." readOnly={ro}>
      <Updated at={props.updated} />
      <form onSubmit={submit} className="space-y-4">
        <Toggle
          id="sec-signup"
          label="Customer sign-ups open"
          description="Turn off to stop new registrations. Existing customers are unaffected."
          checked={v.customerSignupsEnabled}
          disabled={ro}
          onChange={(b) => draft.set('customerSignupsEnabled', b)}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field label="Customer sends per minute (per account)" htmlFor="sec-sends" hint="Excess sends get HTTP 429. 1–600.">
            <NumberInput id="sec-sends" min={1} max={600} disabled={ro} value={v.customerSendsPerMinute} onChange={(n) => draft.set('customerSendsPerMinute', n ?? 1)} />
          </Field>
          <Field label="Customer API calls per minute (per account)" htmlFor="sec-req" hint="All customer endpoints. 10–6,000.">
            <NumberInput id="sec-req" min={10} max={6000} disabled={ro} value={v.customerRequestsPerMinute} onChange={(n) => draft.set('customerRequestsPerMinute', n ?? 10)} />
          </Field>
        </div>
        <p className="text-[11px] text-slate-500">
          Also enforced, not configurable: 10 sign-ups per hour per network address, 10 checkout attempts per minute,
          10 API keys per hour and 10 Sender ID requests per day per account.
        </p>
        <SaveBar dirty={draft.dirty} saving={props.saving} onReset={draft.reset} message={message} disabled={ro} />
      </form>
    </SectionCard>
  );
}

const BADGE_SERVICES: Array<{ id: keyof ServiceSettings['badges']; name: string }> = [
  { id: 'sms', name: 'Bulk SMS' },
  { id: 'data', name: 'Data bundles' },
  { id: 'checkers', name: 'Results checkers' },
  { id: 'airtime', name: 'Airtime' },
];
const BADGE_KINDS: Array<{ id: ServiceBadgeKind; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'new', label: 'New' },
  { id: 'popular', label: 'Popular' },
  { id: 'soon', label: 'Soon' },
  { id: 'beta', label: 'Beta' },
  { id: 'custom', label: 'Custom text' },
];

/**
 * The small label next to each service ("New", "Soon"…) in the customer
 * sidebar, the services grid, the dashboard cards and the public home page.
 */
export function ServicesSection(props: SectionProps<ServiceSettings>) {
  const { draft, message, submit } = useSection(props);
  const v = draft.value;
  const ro = !props.canEdit;
  const setBadge = (id: keyof ServiceSettings['badges'], patch: Partial<ServiceBadge>) =>
    draft.set('badges', { ...v.badges, [id]: { ...v.badges[id], ...patch } });
  const customMissing = BADGE_SERVICES.some((s) => v.badges[s.id].kind === 'custom' && !(v.badges[s.id].text ?? '').trim());
  return (
    <SectionCard
      title="Services"
      description="The badge shown next to each service in the customer dashboard (sidebar, All services, home cards, Buy menu) and on the public home page. Changes show within about a minute."
      readOnly={ro}
    >
      <Updated at={props.updated} />
      <form onSubmit={(e) => (customMissing ? e.preventDefault() : submit(e))} className="space-y-3">
        <ul className="space-y-3">
          {BADGE_SERVICES.map((svc) => {
            const b = v.badges[svc.id];
            const shown = serviceBadgeLabel(b);
            return (
              <li key={svc.id} className="rounded-lg border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <p className="text-sm font-semibold text-slate-900">{svc.name}</p>
                  <p className="text-[11px] text-slate-600" aria-live="polite">
                    Customers see:{' '}
                    {shown ? (
                      <span className="ml-1 px-1.5 py-px rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-800 border border-emerald-200">{shown}</span>
                    ) : (
                      <span className="font-semibold">no badge</span>
                    )}
                    {b.kind !== 'none' && !shown && b.until ? ' (its end date has passed)' : ''}
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Field label="Badge" htmlFor={`badge-${svc.id}`}>
                    <select
                      id={`badge-${svc.id}`}
                      disabled={ro}
                      value={b.kind}
                      onChange={(e) => setBadge(svc.id, { kind: e.target.value as ServiceBadgeKind })}
                      className={inputCls}
                    >
                      {BADGE_KINDS.map((k) => (
                        <option key={k.id} value={k.id}>{k.label}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Custom text" htmlFor={`badge-text-${svc.id}`} hint={b.kind === 'custom' ? 'Up to 14 characters.' : 'Only for "Custom text".'}>
                    <input
                      id={`badge-text-${svc.id}`}
                      maxLength={14}
                      disabled={ro || b.kind !== 'custom'}
                      value={b.text ?? ''}
                      onChange={(e) => setBadge(svc.id, { text: e.target.value || null })}
                      className={inputCls}
                      placeholder="e.g. Back"
                    />
                  </Field>
                  <Field label="Remove after (optional)" htmlFor={`badge-until-${svc.id}`} hint="Last day it shows. Empty: keep it.">
                    <input
                      id={`badge-until-${svc.id}`}
                      type="date"
                      disabled={ro || b.kind === 'none'}
                      value={b.until ?? ''}
                      onChange={(e) => setBadge(svc.id, { until: e.target.value || null })}
                      className={inputCls}
                    />
                  </Field>
                </div>
              </li>
            );
          })}
        </ul>
        <p className="text-[11px] text-slate-500">
          Whether a service can be bought is separate: Airtime stays unavailable until it launches, whatever its badge says.
        </p>
        {customMissing && <p role="alert" className="text-xs text-rose-700">Enter the text for each &ldquo;Custom text&rdquo; badge.</p>}
        <SaveBar dirty={draft.dirty} saving={props.saving} onReset={draft.reset} message={message} disabled={ro} />
      </form>
    </SectionCard>
  );
}

type Testimonial = GeneralSettings['homeTestimonials'][number];

/** Real customer quotes only. The home page hides the section while the list is empty. */
function TestimonialsEditor({ value, disabled, onChange }: { value: Testimonial[]; disabled: boolean; onChange: (v: Testimonial[]) => void }) {
  const set = (i: number, patch: Partial<Testimonial>) => onChange(value.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  return (
    <div>
      <p className="block text-[11px] font-semibold text-slate-600 mb-1">Testimonials</p>
      <p className="text-[11px] text-slate-500 mb-2 leading-snug">
        Add only real quotes, with the customer’s permission. The section stays hidden on the home page until you add one. Up to 6.
      </p>
      <ul className="space-y-3">
        {value.map((t, i) => (
          <li key={i} className="rounded-lg border border-slate-200 p-3 grid grid-cols-1 md:grid-cols-2 gap-2">
            <div className="md:col-span-2">
              <label htmlFor={`t-q-${i}`} className="sr-only">Quote {i + 1}</label>
              <textarea id={`t-q-${i}`} rows={2} maxLength={400} disabled={disabled} value={t.quote} onChange={(e) => set(i, { quote: e.target.value })} className={inputCls} placeholder="What the customer said" />
            </div>
            <div>
              <label htmlFor={`t-n-${i}`} className="sr-only">Name {i + 1}</label>
              <input id={`t-n-${i}`} maxLength={80} disabled={disabled} value={t.name} onChange={(e) => set(i, { name: e.target.value })} className={inputCls} placeholder="Name, e.g. Ama Mensah" />
            </div>
            <div className="flex gap-2">
              <label htmlFor={`t-r-${i}`} className="sr-only">Role {i + 1}</label>
              <input id={`t-r-${i}`} maxLength={80} disabled={disabled} value={t.role ?? ''} onChange={(e) => set(i, { role: e.target.value.trim() ? e.target.value : null })} className={inputCls} placeholder="Role or organisation (optional)" />
              <button type="button" disabled={disabled} onClick={() => onChange(value.filter((_, j) => j !== i))} className="shrink-0 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
      {value.length < 6 && (
        <button type="button" disabled={disabled} onClick={() => onChange([...value, { quote: '', name: '', role: null }])} className="mt-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50">
          Add testimonial
        </button>
      )}
    </div>
  );
}

const CUSTOMER_SITE = ((import.meta.env.VITE_CUSTOMER_SITE_URL as string | undefined) || 'https://profjeroconnect.pages.dev').replace(/\/+$/, '');
const themePreviewUrl = (id: ThemeId) => `${CUSTOMER_SITE}/?theme_preview=${id}`;
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Seasonal themes: one at a time, on its dates, or one always, or off. */
export function AppearanceSection(props: SectionProps<AppearanceSettings>) {
  const { draft, message, submit } = useSection(props);
  const v = draft.value;
  const ro = !props.canEdit;
  const now = new Date();
  const year = now.getUTCFullYear();
  const showing = activeTheme(v, now);
  const setTheme = (id: ThemeId, patch: Partial<AppearanceSettings['themes'][ThemeId]>) =>
    draft.set('themes', { ...v.themes, [id]: { ...v.themes[id], ...patch } });
  const setEid = (y: string, id: 'eid_fitr' | 'eid_adha', date: string | null) =>
    draft.set('eidDates', { ...v.eidDates, [y]: { eid_fitr: v.eidDates[y]?.eid_fitr ?? null, eid_adha: v.eidDates[y]?.eid_adha ?? null, [id]: date } });
  /** The next time a theme shows: this year's window if not over, otherwise next year's. */
  const nextWindow = (id: ThemeId) => {
    const today = now.toISOString().slice(0, 10);
    for (const y of [year - 1, year, year + 1, year + 2]) {
      const w = themeWindow(id, y, v);
      if (w && w.end >= today) return w;
    }
    return null;
  };
  const eidYears = [String(year), String(year + 1)].filter((y) => EID_ESTIMATES[y]);

  return (
    <SectionCard
      title="Seasonal theme"
      description="Light holiday decorations on the logo, header and home-page hero, with a greeting customers can hide. Never on checkout or payment pages, nothing flashes, and motion stops for people who turn on reduce motion. Dates are Ghana time. Write {year} in a greeting to show the year."
      readOnly={ro}
    >
      <Updated at={props.updated} />
      <form onSubmit={submit} className="space-y-4">
        <fieldset>
          <legend className="block text-[11px] font-semibold text-slate-600 mb-1.5">Mode</legend>
          <div className="flex flex-wrap gap-2">
            {([
              ['schedule', 'Follow the schedule'],
              ['always', 'Always one theme'],
              ['off', 'Off'],
            ] as const).map(([id, label]) => (
              <label key={id} className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold ${v.mode === id ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 text-slate-700'}`}>
                <input type="radio" name="theme-mode" value={id} checked={v.mode === id} disabled={ro} onChange={() => draft.set('mode', id)} className="sr-only" />
                {label}
              </label>
            ))}
          </div>
          {v.mode === 'always' && (
            <div className="mt-3 max-w-xs">
              <Field label="Theme to show" htmlFor="theme-always">
                <select id="theme-always" disabled={ro} value={v.alwaysTheme} onChange={(e) => draft.set('alwaysTheme', e.target.value as ThemeId)} className={inputCls}>
                  {THEME_IDS.map((id) => (
                    <option key={id} value={id}>{THEMES[id].name}</option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          <p className="mt-2 text-xs text-slate-700" aria-live="polite">
            Showing now: <strong>{showing ? THEMES[showing.id].name : 'no theme'}</strong>
            {showing?.endsAt ? `, until ${fmtDay(showing.endsAt.slice(0, 10))}` : ''}
            {draft.dirty ? ' (once you save)' : ''}
          </p>
        </fieldset>

        <div className="overflow-x-auto -mx-1">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                <th className="py-2 px-1 font-semibold">Theme</th>
                <th className="py-2 px-1 font-semibold">On</th>
                <th className="py-2 px-1 font-semibold">Days before</th>
                <th className="py-2 px-1 font-semibold">Days after</th>
                <th className="py-2 px-1 font-semibold">Next shows</th>
                <th className="py-2 px-1 font-semibold"><span className="sr-only">Preview</span></th>
              </tr>
            </thead>
            <tbody>
              {THEME_IDS.map((id) => {
                const t = v.themes[id];
                const w = nextWindow(id);
                const isEid = THEMES[id].anchor === 'eid';
                return (
                  <tr key={id} className="border-b border-slate-100 align-top">
                    <td className="py-2 px-1">
                      <p className="font-semibold text-slate-900">{THEMES[id].name}</p>
                      <p className="text-[11px] text-slate-500">{THEMES[id].dateNote}</p>
                      <input
                        aria-label={`${THEMES[id].name} greeting`}
                        maxLength={140}
                        disabled={ro}
                        value={t.greeting ?? ''}
                        placeholder={THEMES[id].defaultGreeting}
                        onChange={(e) => setTheme(id, { greeting: e.target.value || null })}
                        className={`${inputCls} mt-1.5 min-w-[220px]`}
                      />
                    </td>
                    <td className="py-2 px-1">
                      <input type="checkbox" aria-label={`Show ${THEMES[id].name}`} disabled={ro} checked={t.enabled} onChange={(e) => setTheme(id, { enabled: e.target.checked })} className="mt-1 h-4 w-4" />
                    </td>
                    <td className="py-2 px-1">
                      <input type="number" min={0} max={40} aria-label={`${THEMES[id].name}: days before`} disabled={ro} value={t.before} onChange={(e) => setTheme(id, { before: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })} className={`${inputCls} w-16`} />
                    </td>
                    <td className="py-2 px-1">
                      <input type="number" min={0} max={40} aria-label={`${THEMES[id].name}: days after`} disabled={ro} value={t.after} onChange={(e) => setTheme(id, { after: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })} className={`${inputCls} w-16`} />
                    </td>
                    <td className="py-2 px-1 text-slate-800 whitespace-nowrap">
                      {w ? `${fmtDay(w.start)} – ${fmtDay(w.end)}` : isEid ? <span className="text-amber-800">Confirm the date below</span> : '—'}
                    </td>
                    <td className="py-2 px-1">
                      <a href={themePreviewUrl(id)} target="_blank" rel="noopener noreferrer" className="font-semibold text-blue-700 hover:underline whitespace-nowrap">
                        Preview<span className="sr-only"> {THEMES[id].name} (opens the site)</span>
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-slate-500">
          Easter and Farmers&apos; Day are worked out each year. When two themes overlap (Farmers&apos; Day falls inside Christmas), the shorter one shows on its days.
          Preview opens the site with that theme in your browser only.
        </p>

        <div className="rounded-lg border border-slate-200 p-3">
          <p className="text-sm font-semibold text-slate-900">Eid dates</p>
          <p className="text-[11px] text-slate-600 mb-2">
            Eid follows the moon sighting, so each date needs your confirmation. An Eid theme shows only once its date is confirmed. You&apos;ll get a reminder in the bell 3 weeks before.
          </p>
          <ul className="space-y-2">
            {eidYears.flatMap((y) =>
              (['eid_fitr', 'eid_adha'] as const).map((id) => {
                const confirmed = v.eidDates[y]?.[id] ?? null;
                const expected = EID_ESTIMATES[y][id];
                return (
                  <li key={`${y}-${id}`} className="flex flex-wrap items-end gap-2">
                    <Field label={`${THEMES[id].name} ${y}`} htmlFor={`eid-${y}-${id}`} hint={confirmed ? 'Confirmed.' : `Expected around ${fmtDay(expected)}. Not confirmed yet.`}>
                      <input
                        id={`eid-${y}-${id}`}
                        type="date"
                        disabled={ro}
                        value={confirmed ?? ''}
                        onChange={(e) => setEid(y, id, e.target.value || null)}
                        className={`${inputCls} w-44`}
                      />
                    </Field>
                    {!confirmed && !ro && (
                      <button type="button" onClick={() => setEid(y, id, expected)} className="mb-5 text-xs font-semibold text-blue-700 hover:underline">
                        Use {fmtDay(expected)}
                      </button>
                    )}
                  </li>
                );
              }),
            )}
          </ul>
        </div>
        <SaveBar dirty={draft.dirty} saving={props.saving} onReset={draft.reset} message={message} disabled={ro} />
      </form>
    </SectionCard>
  );
}

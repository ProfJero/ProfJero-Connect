import { MessageSquare, Wifi, Code2, Check } from 'lucide-react';

const FEATURES = [
  { icon: MessageSquare, title: 'Bulk SMS from your own name', description: 'Reach thousands at once with your approved Sender ID. Personalise, schedule and track every message.' },
  { icon: Wifi, title: 'Data for every network', description: 'MTN, Telecel and AirtelTigo bundles, usually delivered in minutes. No account needed.' },
  { icon: Code2, title: 'A simple SMS API', description: 'Send, schedule and check delivery from your own website or system.' },
];

const TRUST = ['Mobile Money & card', 'Paystack secured', 'Refund if not delivered', 'Units never expire'];

/**
 * Left panel of Sign in and Sign up, in the public site's style (deep-blue
 * band, gold accent used once). Real claims only: no customer counts or
 * testimonials until there are real ones.
 */
export function LoginHero() {
  return (
    <div className="relative h-full text-white p-10 xl:p-14 flex flex-col justify-center overflow-hidden bg-[radial-gradient(700px_420px_at_90%_-10%,rgba(80,150,255,.5),transparent_60%),linear-gradient(160deg,#0a2a6b_0%,#0f47b3_55%,#1764e0_100%)]">
      <div className="relative max-w-xl space-y-8">
        <div className="space-y-4">
          <p className="inline-flex text-[13px] font-semibold text-[#dbe6ff] bg-white/10 border border-white/15 px-3 py-1 rounded-full">
            Bulk SMS · Data bundles · SMS API
          </p>
          <p className="text-4xl xl:text-5xl font-extrabold leading-[1.05] tracking-tight">
            Reach everyone. <span className="text-[#ffb703]">Instantly.</span>
          </p>
          <p className="text-[#d9e4ff] text-base xl:text-lg leading-relaxed">
            One account for texting your customers, members or parents, and topping up data for any network. Built in Ghana, paid with Mobile Money or card.
          </p>
        </div>

        <ul className="space-y-5">
          {FEATURES.map(({ icon: Icon, title, description }) => (
            <li key={title} className="flex items-start gap-4">
              <span className="w-11 h-11 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
                <Icon className="w-5 h-5 text-[#9cc3ff]" strokeWidth={2} aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] font-bold">{title}</span>
                <span className="block text-sm text-[#d9e4ff] leading-relaxed">{description}</span>
              </span>
            </li>
          ))}
        </ul>

        <ul className="grid grid-cols-2 gap-x-6 gap-y-2.5 pt-6 border-t border-white/15 text-sm font-semibold text-[#e5edff]" aria-label="Why it’s safe">
          {TRUST.map((t) => (
            <li key={t} className="flex items-center gap-2">
              <Check className="w-4 h-4 text-[#9cc3ff]" strokeWidth={2.5} aria-hidden="true" />
              {t}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

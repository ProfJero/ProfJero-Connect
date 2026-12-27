/**
 * Public home page, built into home.html at build time and served at `/`
 * by the Pages worker (pages-worker/_worker.js).
 *
 * Readable without JavaScript: the worker fills the live parts (data
 * prices, SMS packages, quick-buy choices) on the server from the API,
 * with pages-worker/homeRender.js. /home.js (legal/homeClient.ts) adds the
 * tabs, quick buy, calculator and copy buttons, and loads prices itself if
 * the server could not. No price is ever written into this file.
 *
 * Signed-in visitors are sent on to /dashboard by a tiny script that reads
 * a flag the app sets on sign-in (`pj_signed_in`).
 */
import { renderPublicPage } from './legalPages.ts';
import { organizationLd } from './aboutPage.ts';
import { BUSINESS_DEFAULTS as B } from '../../../packages/shared/src/lib/business.ts';

export const HOME_FAQ: Array<{ q: string; a: string }> = [
  { q: 'Do I need an account to buy data?', a: 'No. Enter the phone number, choose a bundle and pay with Mobile Money or card. You can track any order with its order ID or the phone number. An account adds order history and bulk SMS.' },
  { q: 'How fast is data delivered?', a: 'Usually within minutes. If delivery is delayed, we keep trying, and if the bundle has not arrived 24 hours after payment, you are refunded in full automatically.' },
  { q: 'What is an SMS unit?', a: 'One unit sends one SMS page to one recipient. A page holds up to 160 standard characters, or 70 if the message has special characters such as emoji. The app shows the count before you send.' },
  { q: 'Do SMS units expire?', a: 'No. Units stay in your wallet until you use them. There is no monthly fee or contract.' },
  { q: 'What happens if a message fails?', a: 'Units for messages the network or our provider refuses go back to your wallet automatically. You only pay for messages accepted for delivery.' },
  { q: 'Can I send from my own name?', a: 'Yes. Request a Sender ID of up to 11 characters, such as your business name, in the app. The networks review it before first use, usually within one business day.' },
  { q: 'How can I pay?', a: 'By Mobile Money (MTN MoMo, Telecel Cash, AirtelTigo Money) or card, through Paystack. We never see or store your card details or MoMo PIN.' },
  { q: 'Is there an API for developers?', a: 'Yes. Send SMS, check balances and top up from your own system with the same units and prices. See the developer documentation at /developers.' },
];

const I = {
  arrow: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  phone: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></svg>',
  shield: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  refund: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  infinity: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.2 8.4a5 5 0 1 1 0 7.2L12 12 5.8 8.4a5 5 0 1 0 0 7.2L12 12z"/></svg>',
  user: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7H5a2 2 0 0 1 0-4h13v4"/><path d="M3 5v14a2 2 0 0 0 2 2h15V7"/><circle cx="16" cy="14" r="1.5"/></svg>',
  send: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/></svg>',
  chart: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/></svg>',
  mail: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 6-10 7L2 6"/></svg>',
  call: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>',
  chat: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.6A8.4 8.4 0 1 1 21 11.5z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const USE_CASES: Array<{ id: string; tab: string; title: string; points: string[]; sender: string; msg: string }> = [
  { id: 'schools', tab: 'Schools', title: 'Keep every parent informed', points: ['Fees reminders and term dates', 'Results day and PTA meetings', 'Personalised with each child’s name'], sender: 'STMARYSJHS', msg: 'Dear Parent, 2nd term fees for Kwame are due on Friday. Thank you for your support. – St. Mary’s JHS' },
  { id: 'churches', tab: 'Churches', title: 'Reach your whole congregation', points: ['Service times and special programmes', 'Birthday and anniversary wishes', 'Scheduled reminders the night before'], sender: 'GRACECHAPEL', msg: 'Hello Abena, join us this Sunday at 8:00 AM for our Harvest Thanksgiving service. God bless you!' },
  { id: 'business', tab: 'Businesses', title: 'Talk to your customers', points: ['Order updates and delivery notices', 'Promotions to opted-in customers', 'Payment receipts and reminders'], sender: 'PJ-DIGITAL', msg: 'Hi Ama, your order #2041 is ready for pickup at our Kotokuraba shop. Thank you for shopping with us!' },
  { id: 'events', tab: 'Events', title: 'Fill the room, then follow up', points: ['Invitations and RSVP reminders', 'Venue changes, sent in seconds', 'Thank-you messages after the event'], sender: 'CCFESTIVAL', msg: 'Hi Kofi, gates open at 4:00 PM tomorrow at the Victoria Park. Show this SMS at the entrance. See you there!' },
  { id: 'developers', tab: 'Developers', title: 'Send from your own app', points: ['One-time codes and alerts', 'Order and payment notifications', 'Webhooks-free status checks by batch'], sender: 'YOURAPP', msg: 'Your verification code is 482913. It expires in 10 minutes. Do not share it with anyone.' },
];

function codeSamples(base: string): Array<{ id: string; tab: string; code: string }> {
  const url = `${base}/v1/sms/send`;
  const body = `{"recipients":["0241234567"],"message":"Hi Ama, your order is ready.","senderId":"PJ-DIGITAL"}`;
  return [
    { id: 'curl', tab: 'cURL', code: `curl -X POST ${url} \\\n  -H "Authorization: Bearer $PROFJERO_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: order-2041-ready" \\\n  -d '${body}'` },
    { id: 'node', tab: 'Node.js', code: `const res = await fetch("${url}", {\n  method: "POST",\n  headers: {\n    Authorization: \`Bearer \${process.env.PROFJERO_API_KEY}\`,\n    "Content-Type": "application/json",\n    "Idempotency-Key": "order-2041-ready",\n  },\n  body: JSON.stringify({\n    recipients: ["0241234567"],\n    message: "Hi Ama, your order is ready.",\n    senderId: "PJ-DIGITAL",\n  }),\n});\nconsole.log(await res.json());` },
    { id: 'python', tab: 'Python', code: `import os, requests\n\nres = requests.post(\n    "${url}",\n    headers={\n        "Authorization": f"Bearer {os.environ['PROFJERO_API_KEY']}",\n        "Idempotency-Key": "order-2041-ready",\n    },\n    json={\n        "recipients": ["0241234567"],\n        "message": "Hi Ama, your order is ready.",\n        "senderId": "PJ-DIGITAL",\n    },\n)\nprint(res.json())` },
    { id: 'php', tab: 'PHP', code: `<?php\n$ch = curl_init("${url}");\ncurl_setopt_array($ch, [\n  CURLOPT_POST => true,\n  CURLOPT_RETURNTRANSFER => true,\n  CURLOPT_HTTPHEADER => [\n    "Authorization: Bearer " . getenv("PROFJERO_API_KEY"),\n    "Content-Type: application/json",\n    "Idempotency-Key: order-2041-ready",\n  ],\n  CURLOPT_POSTFIELDS => json_encode([\n    "recipients" => ["0241234567"],\n    "message" => "Hi Ama, your order is ready.",\n    "senderId" => "PJ-DIGITAL",\n  ]),\n]);\necho curl_exec($ch);` },
  ];
}

/** Tabs whose panels are all visible without JavaScript (each panel has its own heading then). */
function tabs(id: string, label: string, items: Array<{ id: string; tab: string; panel: string; heading: string }>, panelClass = 'tab-panel'): string {
  return `<div class="tablist" role="tablist" aria-label="${label}">${items
    .map((t, i) => `<button type="button" role="tab" id="${id}-t-${t.id}" aria-controls="${id}-p-${t.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${t.tab}</button>`)
    .join('')}</div>${items
    .map((t, i) => `<div class="${panelClass}${i === 0 ? ' active' : ''}" role="tabpanel" id="${id}-p-${t.id}" aria-labelledby="${id}-t-${t.id}" tabindex="0"><h3 class="panel-h">${t.heading}</h3>${t.panel}</div>`)
    .join('')}`;
}

const HOME_CSS = `
.h2{font-size:clamp(28px,3.8vw,42px);line-height:1.12;letter-spacing:-.03em;margin:0;font-weight:800}
.center{text-align:center}
.eyebrow{margin:0 0 10px;font-size:13px;font-weight:750;letter-spacing:.09em;text-transform:uppercase;color:var(--brand)}
.lead{font-size:18px;color:var(--muted);margin:14px 0 0;max-width:42em}
.sec{padding:96px 0}
.sec.tight{padding:72px 0}
.sec.alt{background:var(--bg-soft);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.sec-head{max-width:760px;margin:0 0 36px}
.sec-head.center{margin-left:auto;margin-right:auto;text-align:center}.sec-head.center .lead{margin-left:auto;margin-right:auto}
@media (max-width:640px){.sec{padding:56px 0}.sec.tight{padding:48px 0}.lead{font-size:17px}}
.panel-h{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
html:not(.js) .tablist,html:not(.js) .net-tabs{display:none}
html:not(.js) .panel-h{position:static;width:auto;height:auto;clip:auto;font-size:18px;margin:24px 0 12px}
.js .tab-panel:not(.active),.js .net-panel:not(.active),.js .code-panel:not(.active){display:none}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;flex:none}
.dot.mtn{background:#ffcc00;box-shadow:0 0 0 1px rgba(0,0,0,.25) inset}.dot.telecel{background:#e60000}.dot.airteltigo{background:linear-gradient(135deg,#0033a0 50%,#e4002b 50%)}

/* Hero */
.hero{position:relative;background:radial-gradient(900px 520px at 85% -10%,rgba(80,150,255,.55),transparent 60%),linear-gradient(160deg,var(--hero-a) 0%,var(--hero-b) 55%,var(--hero-c) 100%);color:#fff;padding:64px 0 120px;overflow:hidden}
.hero::after{content:"";position:absolute;left:-10%;right:-10%;bottom:-1px;height:96px;background:var(--bg);border-radius:50% 50% 0 0/100% 100% 0 0}
.hero-grid{position:relative;z-index:1;display:grid;grid-template-columns:1fr 1.15fr;gap:40px;align-items:center}.hero-grid>*{min-width:0}
.kicker{display:inline-flex;align-items:center;gap:8px;margin:0 0 18px;font-size:14px;font-weight:650;color:#dbe6ff;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16);padding:6px 12px;border-radius:999px}
.hero h1{font-size:clamp(42px,6.2vw,76px);line-height:1;letter-spacing:-.045em;margin:0;font-weight:850}
.hero h1 .gold{color:var(--gold)}
.hero .sub{font-size:19px;line-height:1.55;color:#d9e4ff;max-width:33em;margin:22px 0 28px}
.ctas{display:flex;gap:12px;flex-wrap:wrap}
.trust{list-style:none;padding:0;margin:30px 0 0;display:grid;grid-template-columns:repeat(2,max-content);gap:12px 28px;font-size:15px;font-weight:600;color:#e5edff}
.trust li{display:flex;align-items:center;gap:8px}.trust svg{color:#9cc3ff}
.stage{display:grid;grid-template-columns:minmax(0,1fr) 204px;gap:22px;align-items:center}.stage>*{min-width:0}
.stage-side{display:grid;gap:14px;align-content:center}
.phone{background:#fff;color:#14223f;border-radius:30px;padding:12px 10px 14px;box-shadow:0 40px 80px -30px rgba(0,0,0,.6),0 0 0 8px rgba(255,255,255,.08)}
.phone-top{display:flex;justify-content:space-between;align-items:center;font-size:11px;font-weight:650;padding:2px 8px 8px}.phone-top i{width:64px;height:20px;border-radius:20px;background:#0b1220}
.phone-head{display:flex;gap:8px;align-items:center;padding:6px 4px 10px;border-bottom:1px solid #eef2f8;margin-bottom:12px}.phone-head strong{display:block;font-size:14px}.phone-head small{font-size:11px;color:#5b6884}
.avatar{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:13px;background:#1764e0;color:#fff;flex:none}
.bubble{font-size:12.5px;line-height:1.4;padding:8px 10px;border-radius:16px 16px 16px 4px;margin:0 4px 10px;background:#eef3fb;color:#14223f}
.phone-foot{font-size:11px;text-align:right;padding-right:8px;color:#5b6884}
.dcard{display:grid;gap:2px;background:#fff;color:#14223f;border-radius:18px;padding:16px;box-shadow:0 30px 60px -24px rgba(0,0,0,.55)}
.dc-row{display:flex;justify-content:space-between;align-items:center}.dc-amt{font-weight:800;font-size:18px}
.dc-net{font-size:12px;font-weight:800;padding:3px 9px;border-radius:6px;background:#eef3fb;color:#14223f;justify-self:start}.dc-net.mtn{background:#ffcc00;color:#1a1a1a}.dc-net.telecel{background:#e60000;color:#fff}.dc-net.airteltigo{background:#0033a0;color:#fff}
.dc-size{font-weight:700;margin-top:6px}.dc-to{font-size:13px;color:#5b6884}
.dc-ok{display:inline-flex;gap:6px;align-items:center;margin-top:8px;font-size:13px;font-weight:700;padding:4px 10px;border-radius:999px;background:#e7f8ef;color:#0b7a43;justify-self:start}
.dc-soon{background:#eef3fb;color:#1d3b74}
.rate-chip{background:#0b1730;color:#fff;border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:10px 14px;font-size:13px;box-shadow:0 20px 40px -16px rgba(0,0,0,.6)}.rate-chip strong{display:block;font-size:20px;letter-spacing:-.01em}
.qb{background:var(--card);color:var(--text);border-radius:22px;padding:24px;box-shadow:0 40px 90px -30px rgba(0,0,0,.6);border:1px solid var(--line)}
.qb h2{font-size:20px;margin:0 0 14px;letter-spacing:-.01em}
.qb fieldset{border:0;margin:0;padding:0}.qb legend,.qb label.lbl{display:block;font-size:14px;font-weight:650;margin:14px 0 6px}
.qb legend{margin-top:0}
.nets{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.nets label{position:relative}.nets input{position:absolute;opacity:0;inset:0;margin:0}
.nets span{display:flex;align-items:center;justify-content:center;gap:7px;min-height:46px;border:1.5px solid var(--line-strong);border-radius:12px;font-weight:650;font-size:15px;cursor:pointer;background:var(--card)}
.nets input:checked+span{border-color:var(--brand);background:var(--soft);color:var(--brand-ink);box-shadow:0 0 0 1px var(--brand) inset}
.nets input:focus-visible+span{outline:3px solid #ffb703;outline-offset:2px}
.nets label.none{opacity:.45}
.qb input[type=tel],.qb select{width:100%;min-height:50px;border:1.5px solid var(--line-strong);border-radius:12px;padding:12px 14px;font-size:16px;background:var(--card);color:var(--text)}
.qb input::placeholder{color:#8b97ad}
.qb input:focus,.qb select:focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px rgba(23,100,224,.25)}
.qb-hint{min-height:18px;margin:4px 0 -8px;font-size:13px;color:var(--muted)}
.qb-total{display:flex;justify-content:space-between;align-items:baseline;margin:14px 0 14px}.qb-total span{color:var(--muted)}.qb-total strong{font-size:26px;letter-spacing:-.02em}
.qb-note{font-size:13px;text-align:center;margin:12px 0 0;color:var(--muted)}
.qb-msg{display:none;border-radius:12px;padding:12px 14px;font-size:14px;margin:0 0 12px}
.qb[data-state=paused] .qb-msg.qb-paused{display:block;background:var(--warn-bg);color:var(--warn)}
.qb-msg.qb-night{display:block;background:var(--soft);color:var(--brand-ink)}.qb-msg.qb-night[hidden]{display:none}
.qb[data-state=paused] button[type=submit]{opacity:.55;cursor:not-allowed}
.qb[data-state=soon] .qb-fields{display:none}.qb[data-state=soon] .qb-msg.qb-soon{display:block;background:var(--soft);color:var(--brand-ink);padding:18px}
.qb-soon strong{display:block;font-size:17px;margin-bottom:4px}.qb-soon a{font-weight:700;color:var(--brand)}
@media (max-width:1100px){.hero-grid{grid-template-columns:1fr;gap:48px}.stage{width:100%;max-width:620px;margin:0 auto}}
@media (max-width:640px){.hero{padding:32px 0 110px}.hero .sub{font-size:17px}.trust{grid-template-columns:1fr 1fr;gap:10px 14px;font-size:14px}.stage{grid-template-columns:1fr}.stage-side{display:none}.qb{padding:20px}.ctas .btn{flex:1 1 100%;white-space:normal;text-align:center}}

/* Data prices */
.net-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 24px}
.net-tabs [role=tab],.tablist [role=tab]{display:inline-flex;align-items:center;gap:8px;min-height:46px;padding:10px 18px;border-radius:999px;border:1.5px solid var(--line-strong);background:var(--card);color:var(--text);font-weight:650;font-size:15px;cursor:pointer}
.net-tabs [aria-selected=true],.tablist [aria-selected=true]{background:var(--text);border-color:var(--text);color:var(--bg)}
.count{font-size:12px;font-weight:700;padding:1px 7px;border-radius:999px;background:var(--soft);color:var(--brand-ink)}
.net-tabs [aria-selected=true] .count{background:rgba(255,255,255,.18);color:inherit}
.bundles{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:14px}
.bundle{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px;transition:transform .15s,box-shadow .15s,border-color .15s}
.bundle:hover{transform:translateY(-2px);box-shadow:var(--shadow);border-color:var(--line-strong)}
.b-size{font-size:24px;font-weight:800;letter-spacing:-.02em}.b-price{font-weight:750;font-size:17px;color:var(--brand)}.b-per{font-size:13px;color:var(--muted)}
.b-buy{margin-top:14px;text-align:center;font-weight:700;font-size:15px;padding:10px;border-radius:10px;background:var(--soft);color:var(--brand-ink);text-decoration:none;min-height:44px}
.b-buy:hover{background:var(--soft-2)}.b-buy.off{color:var(--muted);background:var(--bg-soft)}
.see-all{display:none}
@media (max-width:640px){.net-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}.net-tabs [role=tab]{justify-content:center;padding:8px 6px;font-size:14px;gap:6px}.net-tabs .count{display:none}.bundles{grid-template-columns:1fr 1fr;gap:10px}.bundle{padding:14px}.b-size{font-size:21px}
  .js .net-panel:not(.all) .bundle.more{display:none}
  .js .see-all{display:block;width:100%;margin-top:12px;min-height:48px;border-radius:12px;border:1.5px solid var(--line-strong);background:var(--card);font-weight:700;cursor:pointer}}
.notice{background:var(--warn-bg);color:var(--warn);border-radius:14px;padding:14px 16px;margin:0 0 20px}
#data{padding-top:48px}
.soon{display:flex;gap:16px;align-items:flex-start;background:var(--soft);color:var(--brand-ink);border-radius:20px;padding:28px}
.soon h3{margin:0 0 4px;font-size:20px;color:var(--text)}.soon p{margin:0;color:var(--muted)}.soon svg{flex:none;color:var(--brand);margin-top:2px}
.soon-links{display:flex;gap:18px;flex-wrap:wrap;margin-top:12px!important}.soon-links a{font-weight:700}
.data-foot{display:flex;flex-wrap:wrap;gap:12px 24px;margin:24px 0 0;color:var(--muted);font-size:15px}.data-foot a{font-weight:700}
.mtn-chk{box-sizing:border-box;max-width:100%;margin:20px 0 0;display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:var(--card,#fff)}
.mtn-chk p{margin:0;flex:1 1 240px;min-width:0;font-size:15px;color:var(--muted)}.mtn-chk p strong{display:block;color:var(--ink);font-size:16px}
.mtn-chk .f{display:flex;flex-wrap:wrap;gap:8px;flex:1 1 280px;min-width:0}
.mtn-chk input{flex:1 1 150px;min-width:0;width:100%;font:inherit;font-size:16px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:transparent;color:inherit}
.mtn-chk button{font:inherit;font-weight:700;padding:10px 16px;border-radius:10px;border:1px solid var(--brand);background:transparent;color:var(--brand);cursor:pointer}
.mtn-chk button:hover{background:var(--brand);color:#fff}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}

/* SMS pricing */
.sms-grid{display:grid;grid-template-columns:390px 1fr;gap:28px;align-items:start}
@media (max-width:1000px){.sms-grid{grid-template-columns:1fr}}
.calc{background:#0b1730;color:#fff;border-radius:22px;padding:26px;box-shadow:0 30px 60px -30px rgba(11,23,48,.7);position:sticky;top:92px}
:root[data-theme=dark] .calc{background:#0e1c3a;border:1px solid var(--line)}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]) .calc{background:#0e1c3a;border:1px solid var(--line)}}
@media (max-width:1000px){.calc{position:static}}
.calc h3{margin:0 0 14px;font-size:19px}
.seg{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;border-radius:12px;background:rgba(255,255,255,.08);margin:0 0 18px;border:0}
.seg label{position:relative}.seg input{position:absolute;opacity:0;inset:0;margin:0}
.seg span{display:flex;justify-content:center;align-items:center;min-height:40px;border-radius:9px;font-weight:650;font-size:14px;cursor:pointer;color:#c9d6f0}
.seg input:checked+span{background:#fff;color:#0b1730}.seg input:focus-visible+span{outline:3px solid #ffb703}
.calc label.lbl{font-size:14px;font-weight:650;color:#c9d6f0}
.calc-input{display:flex;align-items:center;gap:10px;border-radius:14px;padding:6px 16px;margin:6px 0 16px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18)}
.calc-input:focus-within{border-color:#7cb0ff;box-shadow:0 0 0 3px rgba(124,176,255,.3)}
.calc-input span{font-size:20px;font-weight:700;color:#c9d6f0}
.calc-input input{border:0;background:none;width:100%;font-size:30px;font-weight:800;color:#fff;outline:none;min-height:52px;letter-spacing:-.02em}
.calc output{display:block;border-radius:14px;padding:16px;margin-bottom:16px;background:rgba(23,100,224,.28);border:1px solid rgba(124,176,255,.35);min-height:96px}
.calc-big{margin:0;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}.calc-big strong{font-size:34px;letter-spacing:-.03em}.calc-big span{color:#c9d6f0}
.calc-meta{display:flex;gap:6px 16px;flex-wrap:wrap;font-size:14px;margin:6px 0 0;color:#c9d6f0}.calc-meta b{color:#fff}
.calc-err{margin:0;color:#ffd38a}
.calc-note{font-size:13px;margin:12px 0 0;text-align:center;color:#c9d6f0}
.calc .btn.primary{box-shadow:none}
html:not(.js) .calc .js-only{display:none}
.pkgs{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}
.pkg{position:relative;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px;display:flex;flex-direction:column}
.pkg.rec{border-color:var(--brand);box-shadow:0 0 0 1px var(--brand) inset}
.pkg-name{font-size:14px;font-weight:650;color:var(--muted);margin:0}.pkg-price{font-size:28px;font-weight:800;letter-spacing:-.025em;margin:2px 0 0}
.pkg-units{margin:2px 0 0;font-size:15px}.pkg-rate{margin:0;font-size:13px;color:var(--muted)}
.pkg-buy{margin-top:14px;text-align:center;font-weight:700;font-size:15px;padding:10px;border-radius:10px;background:var(--soft);color:var(--brand-ink);text-decoration:none;min-height:44px}
.pkg-buy:hover{background:var(--soft-2)}
.tag{position:absolute;top:-11px;right:14px;font-size:12px;font-weight:750;padding:3px 10px;border-radius:999px}
.tag.rec{background:var(--btn);color:#fff}.tag.best{background:#0b7a43;color:#fff}
@media (max-width:640px){
  .pkgs{grid-template-columns:1fr;gap:0;border:1px solid var(--line);border-radius:16px;overflow:hidden;background:var(--card)}
  .pkg{display:grid;grid-template-columns:1fr auto;grid-template-areas:"name price" "units rate";align-items:baseline;gap:0 12px;border:0;border-bottom:1px solid var(--line);border-radius:0;padding:14px 40px 14px 16px}
  .pkg:last-child{border-bottom:0}
  .pkg.rec{box-shadow:none;background:var(--soft);border-color:var(--line)}
  .pkg-name{grid-area:name;color:var(--text);font-size:16px;font-weight:700}.pkg-price{grid-area:price;font-size:18px;margin:0;text-align:right}
  .pkg-units{grid-area:units;color:var(--muted);font-size:14px}.pkg-rate{grid-area:rate;text-align:right}
  .pkg-buy{position:absolute;inset:0;margin:0;padding:0;background:none;font-size:0;border-radius:0}
  .pkg-buy::after{content:"›";position:absolute;right:16px;top:50%;transform:translateY(-50%);font-size:24px;color:var(--muted)}
  .tag{position:static;grid-column:1/-1;justify-self:start;margin:0 0 4px;font-size:11px}
}
.more-link{margin:28px 0 0}.more-link a{display:inline-flex;gap:6px;align-items:center;font-weight:700;text-decoration:none}

/* Features */
.features{display:grid;grid-template-columns:repeat(4,1fr);gap:20px;list-style:none;margin:0;padding:0}
@media (max-width:1180px){.features{grid-template-columns:repeat(3,1fr)}}
@media (max-width:960px){.features{grid-template-columns:1fr 1fr}}@media (max-width:600px){.features{grid-template-columns:1fr}}
.feat{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:22px;display:flex;flex-direction:column}
.feat h3{margin:18px 0 6px;font-size:19px;letter-spacing:-.01em;display:flex;align-items:center;gap:8px;flex-wrap:wrap}.feat p{margin:0;color:var(--muted)}
.svc-badge{font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:3px 8px;border-radius:999px;background:var(--soft);color:var(--brand-ink);line-height:1.2}
.feat .mini .seal{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em}
.mini{background:var(--bg-soft);border:1px solid var(--line);border-radius:14px;padding:14px;min-height:118px;display:flex;flex-direction:column;justify-content:center;gap:8px;font-size:13px}
.mini .row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.chip{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;background:var(--soft);color:var(--brand-ink)}
.chip.ok{background:var(--ok-bg);color:var(--ok)}
.bar{height:8px;border-radius:999px;background:var(--line);overflow:hidden}.bar i{display:block;height:100%;width:100%;background:linear-gradient(90deg,#1764e0,#38bdf8)}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
.mb{background:var(--card);border:1px solid var(--line);border-radius:12px 12px 12px 4px;padding:8px 10px;line-height:1.4}
.var{color:var(--brand);font-weight:700}
.cal{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center;font-size:11px;color:var(--muted)}.cal b{display:block;padding:4px 0;border-radius:6px}.cal .on{background:var(--btn);color:#fff}

/* Use cases */
.uc{display:grid;grid-template-columns:1.1fr .9fr;gap:40px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:24px;padding:36px;margin-top:20px}
@media (max-width:860px){.uc{grid-template-columns:1fr;padding:24px;gap:24px}}
.uc h4{font-size:24px;letter-spacing:-.02em;margin:0 0 12px}
.uc ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}.uc li{display:flex;gap:10px;align-items:flex-start}.uc li svg{color:var(--ok);margin-top:5px;flex:none}
.uc .sms{background:var(--bg-soft);border:1px solid var(--line);border-radius:20px;padding:18px}
.uc .sms .from{display:flex;align-items:center;gap:10px;margin-bottom:12px;font-weight:750;font-size:14px}
.uc .sms .from small{display:block;color:var(--muted);font-weight:500;font-size:12px}
.uc .sms p{margin:0;background:var(--card);border:1px solid var(--line);border-radius:16px 16px 16px 4px;padding:12px 14px;line-height:1.5}
.tablist{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}
@media (max-width:640px){.tablist{flex-wrap:nowrap;overflow-x:auto;justify-content:flex-start;padding-bottom:6px;margin:0 -16px;padding-left:16px;padding-right:16px;scrollbar-width:none}.tablist [role=tab]{flex:none}}

/* Developers */
.dev{display:grid;grid-template-columns:.85fr 1.15fr;gap:40px;align-items:center}
@media (max-width:960px){.dev{grid-template-columns:1fr}}
.dev ul{list-style:none;padding:0;margin:20px 0 28px;display:grid;gap:10px}.dev li{display:flex;gap:10px}.dev li svg{color:var(--ok);margin-top:5px;flex:none}
.code{background:#0b1220;color:#dbe6ff;border-radius:20px;overflow:hidden;border:1px solid #1e2a44;box-shadow:var(--shadow)}
.code-top{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-bottom:1px solid #1e2a44}
.code .tablist{justify-content:flex-start;flex-wrap:nowrap;overflow-x:auto;margin:0;padding:0}
.code .tablist [role=tab]{min-height:38px;padding:6px 12px;border:0;background:transparent;color:#a9b8d6;border-radius:8px;font-size:14px}
.code .tablist [aria-selected=true]{background:#1c2a48;color:#fff}
.copy{flex:none;min-height:38px;padding:6px 12px;border-radius:8px;border:1px solid #2a3a5c;background:transparent;color:#dbe6ff;font-weight:650;font-size:14px;cursor:pointer}
.code-panel{overflow-x:auto}.code pre{margin:0;padding:18px 20px;width:max-content;min-width:100%;font:13.5px/1.65 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:2}
html:not(.js) .code .panel-h{color:#fff;margin:16px 20px 0}

/* How it works */
.steps{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(4,1fr);gap:20px;counter-reset:s}
@media (max-width:960px){.steps{grid-template-columns:1fr 1fr}}@media (max-width:520px){.steps{grid-template-columns:1fr}}
.steps li{position:relative;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:24px;counter-increment:s}
.steps .ic{width:48px;height:48px;border-radius:14px;display:grid;place-items:center;background:var(--soft);color:var(--brand)}
.steps li::after{content:counter(s);position:absolute;top:20px;right:22px;font-size:40px;font-weight:850;color:var(--line);letter-spacing:-.04em}
.steps h3{margin:16px 0 4px;font-size:18px}.steps p{margin:0;color:var(--muted)}

/* Trust */
.guar{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;list-style:none;margin:0;padding:0}
@media (max-width:960px){.guar{grid-template-columns:1fr 1fr}}@media (max-width:520px){.guar{grid-template-columns:1fr}}
.guar li{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:20px}
.guar .ic{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:var(--ok-bg);color:var(--ok)}
.guar h3{margin:14px 0 4px;font-size:17px}.guar p{margin:0;color:var(--muted);font-size:15px}
.support{margin-top:24px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:20px 24px}
.support p{margin:0;display:flex;align-items:center;gap:10px;font-weight:650}.support p svg{color:var(--brand)}
.support .acts{display:flex;flex-wrap:wrap;gap:10px}
.stats{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:0 0 24px}
.stats div{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:20px;text-align:center}.stats strong{display:block;font-size:34px;letter-spacing:-.03em}.stats span{color:var(--muted)}
.quotes{list-style:none;margin:28px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.quotes li{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:22px}.quotes blockquote{margin:0}.quotes blockquote p{margin:0;font-size:17px}
.quotes .who{margin:14px 0 0;color:var(--muted);font-size:14px}.quotes .who strong{display:block;color:var(--text);font-size:15px}
[data-live="home-quotes"]{margin-top:56px}

/* FAQ */
.faq{max-width:820px;margin:0 auto;border-top:1px solid var(--line)}
.faq details{border-bottom:1px solid var(--line)}
.faq summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:16px;padding:20px 4px;font-weight:700;font-size:17px;min-height:48px}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:"+";font-size:26px;font-weight:400;color:var(--brand);flex:none;transition:transform .2s}
.faq details[open] summary::after{transform:rotate(45deg)}
.faq details p{margin:0;padding:0 4px 20px;color:var(--muted);max-width:68ch}

/* Final CTA */
.cta-band{margin:0 0 96px}
.cta-box{background:radial-gradient(700px 300px at 90% 0%,rgba(80,150,255,.5),transparent 60%),linear-gradient(140deg,var(--hero-a),var(--hero-c));color:#fff;border-radius:28px;padding:56px clamp(24px,5vw,64px);display:flex;align-items:center;justify-content:space-between;gap:24px;flex-wrap:wrap}
.cta-box h2{margin:0;font-size:clamp(28px,3.6vw,40px);letter-spacing:-.03em;line-height:1.1}.cta-box p{margin:10px 0 0;color:#d9e4ff;font-size:18px}
@media (max-width:640px){.cta-band{margin-bottom:56px}.cta-box{padding:36px 22px}.cta-box .ctas{width:100%}.cta-box .btn{flex:1 1 100%}}
`;

export function renderHomePage(opts: { apiUrl: string; siteUrl: string; publicApiUrl?: string }): string {
  const docsBase = (opts.publicApiUrl || `${opts.siteUrl}/api`).replace(/\/+$/, '');
  const samples = codeSamples(docsBase);
  const tel = B.phone.replace(/\s+/g, '');
  const waDefault = tel.startsWith('0') ? `233${tel.slice(1)}` : tel.replace(/^\+/, '');
  const pending = (what: string) => `<p class="loading">Loading current ${what}…</p>`;

  const main = `
<section class="hero" aria-labelledby="home-h">
  <div class="container hero-grid">
    <div>
      <p class="kicker">Bulk SMS · Data bundles · SMS API</p>
      <h1 id="home-h">Reach everyone. <span class="gold">Instantly.</span></h1>
      <p class="sub">Send bulk SMS from your own name, buy data for MTN, Telecel and AirtelTigo, and connect your systems with a simple API. Built in Ghana, paid with Mobile Money or card.</p>
      <div class="ctas">
        <a class="btn gold" href="/signup">Create free account ${I.arrow}</a>
        <a class="btn light" href="/data">Buy data, no account needed</a>
      </div>
      <ul class="trust" aria-label="Why it’s safe">
        <li>${I.phone}Mobile Money &amp; card</li>
        <li>${I.shield}Paystack secured</li>
        <li>${I.refund}Refund if not delivered</li>
        <li>${I.infinity}Units never expire</li>
      </ul>
    </div>
    <div class="stage">
      <form class="qb" action="/data" method="get" aria-labelledby="qb-h" data-live="qb" data-state="open">
        <h2 id="qb-h">Buy data in seconds</h2>
        <p class="qb-msg qb-paused" role="status">Data purchases are temporarily paused. Prices are still shown; please try again shortly.</p>
        <p class="qb-msg qb-night" role="status" data-testid="qb-night" hidden></p>
        <div class="qb-msg qb-soon" role="status"><strong>Data sales are back soon</strong>We are restocking bundles. Please check back shortly, or <a href="/data/track">track an existing order</a>.</div>
        <div class="qb-fields">
          <fieldset>
            <legend>Network</legend>
            <div class="nets">
              <label><input type="radio" name="network" value="MTN" checked /><span><i class="dot mtn" aria-hidden="true"></i>MTN</span></label>
              <label><input type="radio" name="network" value="Telecel" /><span><i class="dot telecel" aria-hidden="true"></i>Telecel</span></label>
              <label><input type="radio" name="network" value="AirtelTigo" /><span><i class="dot airteltigo" aria-hidden="true"></i>AirtelTigo</span></label>
            </div>
          </fieldset>
          <label class="lbl" for="qb-number">Phone number</label>
          <input id="qb-number" name="number" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 123 4567" aria-describedby="qb-hint" />
          <p class="qb-hint" id="qb-hint" aria-live="polite"></p>
          <label class="lbl" for="qb-bundle">Bundle</label>
          <select id="qb-bundle" name="bundle" data-live="qb-options" data-pending><option value="">Choose a bundle</option></select>
          <div class="qb-total"><span>You pay</span><strong id="qb-total" aria-live="polite">—</strong></div>
          <button class="btn primary wide" type="submit">Continue ${I.arrow}</button>
          <p class="qb-note">No account needed · Usually delivered in minutes</p>
        </div>
      </form>
      <div class="stage-side">
        <div class="rate-chip" aria-hidden="true">SMS from<strong data-live="min-rate" data-pending>—</strong>per unit</div>
      <div class="phone" aria-hidden="true">
        <div class="phone-top"><span>9:41</span><i></i><span>5G</span></div>
        <div class="phone-head"><div class="avatar">PJ</div><div><strong>PJ-DIGITAL</strong><small>Text message · now</small></div></div>
        <div class="bubble">Hi Ama, your order is ready for pickup at our Kotokuraba shop. Thank you for shopping with us!</div>
        <div class="bubble">Reminder: our end-of-year sale starts on Friday. See you there!</div>
        <div class="phone-foot">Delivered</div>
      </div>
      <div class="dcard" aria-hidden="true" data-live="hero-card" data-pending><span class="dc-size">Data bundles</span><span class="dc-ok">Usually delivered in minutes</span></div>
      </div>
    </div>
  </div>
</section>

<section class="sec tight" id="data" aria-labelledby="data-h">
  <div class="container">
    <div class="sec-head reveal">
      <p class="eyebrow">Data bundles</p>
      <h2 class="h2" id="data-h">Data for every network</h2>
      <p class="lead">Usually delivered in minutes. No account needed: pay with Mobile Money or card, then track the order with the phone number.</p>
    </div>
    <div data-live="home-data" data-pending>${pending('data prices')}<noscript><p class="notice">Live prices are unavailable right now. See <a href="/data">Buy data</a>.</p></noscript></div>
    <p class="data-foot"><span>Refunded automatically if not delivered within 24 hours.</span><a href="/data/track">Track an order</a></p>
    <form class="mtn-chk" action="/check-number" method="get" aria-label="Check an MTN number">
      <p><strong>New MTN SIM?</strong>Check that MTN has approved the number for data before you buy. Free.</p>
      <span class="f"><label class="sr-only" for="mtn-chk-n">MTN number</label><input id="mtn-chk-n" name="n" type="tel" inputmode="tel" placeholder="024 123 4567" maxlength="16" required /><button type="submit">Check number</button></span>
    </form>
  </div>
</section>

<section class="sec alt" id="sms" aria-labelledby="sms-h">
  <div class="container">
    <div class="sec-head reveal">
      <p class="eyebrow">Bulk SMS pricing</p>
      <h2 class="h2" id="sms-h">Pay for what you send. Units never expire.</h2>
      <p class="lead">Pick a package, or type any amount and see exactly how many messages you get. Bigger top-ups get a lower rate.</p>
    </div>
    <div class="sms-grid">
      <div class="calc" aria-labelledby="calc-h">
        <h3 id="calc-h">SMS calculator</h3>
        <noscript><p class="calc-note" style="text-align:left">Turn on JavaScript to use the calculator, or see the rate for every amount on the <a href="/pricing#custom" style="color:#fff">pricing page</a>.</p></noscript>
        <div class="js-only">
          <fieldset class="seg"><legend class="sr">Calculate by</legend>
            <label><input type="radio" name="calc-mode" value="amount" checked /><span>Amount (GH₵)</span></label>
            <label><input type="radio" name="calc-mode" value="units" /><span>Messages</span></label>
          </fieldset>
          <label class="lbl" id="calc-label" for="calc-in">Amount you top up</label>
          <div class="calc-input"><span id="calc-prefix" aria-hidden="true">GH₵</span><input id="calc-in" inputmode="decimal" autocomplete="off" value="100" /></div>
          <output id="calc-out" for="calc-in" aria-live="polite"><p class="calc-err">Loading prices…</p></output>
          <a class="btn primary wide" id="calc-cta" href="/wallet/add-funds">Top up</a>
          <p class="calc-note">Same prices as checkout. Sign in or create a free account to top up.</p>
        </div>
      </div>
      <div data-live="home-sms" data-pending>${pending('SMS packages')}</div>
    </div>
    <p class="more-link"><a href="/pricing">See every rate and the full FAQ ${I.arrow}</a></p>
  </div>
</section>

<section class="sec" aria-labelledby="feat-h">
  <div class="container">
    <div class="sec-head center reveal">
      <p class="eyebrow">Everything in one account</p>
      <h2 class="h2" id="feat-h">Built for how Ghana communicates</h2>
      <p class="lead">From one reminder to fifty thousand customers, with the tools to make every message count.</p>
    </div>
    <ul class="features">
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="row"><span class="chip">To: 1,248 contacts</span><span class="chip ok">${I.check}Sent</span></div><div class="bar"><i></i></div><div class="row"><span>1,248 of 1,248</span><span>Delivered</span></div></div>
        <h3>Bulk SMS<span class="svc-badge" data-badge="sms" hidden></span></h3><p>Send one message to thousands of people at once, from contacts, groups or a pasted list.</p></li>
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="mb mono">Hi <span class="var">{first_name}</span>, your balance is <span class="var">{amount}</span>.</div><div class="mb">Hi Kofi, your balance is GH₵120.</div></div>
        <h3>Personalised SMS</h3><p>Greet each person by name and fill in their own details from a spreadsheet, in one campaign.</p></li>
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="cal"><b>M</b><b>T</b><b>W</b><b>T</b><b class="on">F</b><b>S</b><b>S</b></div><div class="row"><span><strong>Fri, 8:00 AM</strong></span><span class="chip">Scheduled</span></div></div>
        <h3>Scheduling</h3><p>Write now, send later. Reminders go out at the right moment, even while you sleep.</p></li>
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="row"><span class="mono" style="font-size:16px;font-weight:800">YOURBRAND</span><span class="chip ok">${I.check}Approved</span></div><div class="row" style="color:var(--muted)"><span>Up to 11 characters</span><span>Reviewed by networks</span></div></div>
        <h3>Sender IDs</h3><p>Messages arrive from your business name, not a random number, so people know it’s you.</p></li>
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="row"><span style="display:flex;gap:6px"><i class="dot mtn"></i><i class="dot telecel"></i><i class="dot airteltigo"></i></span><span class="chip ok">${I.check}Delivered</span></div><div class="row"><span><strong>5GB</strong> to 024 ••• 4567</span><span>in minutes</span></div></div>
        <h3>Data bundles<span class="svc-badge" data-badge="data" hidden></span></h3><p>MTN, Telecel and AirtelTigo bundles for any number, with or without an account.</p></li>
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="row"><span><strong>WASSCE</strong> results checker</span><span class="chip ok">${I.check}Ready</span></div><div class="row"><span class="seal">Serial WRC•••••</span><span class="seal">PIN ••••••</span></div></div>
        <h3>Results checkers<span class="svc-badge" data-badge="checkers" hidden></span></h3><p>BECE and WASSCE checkers in seconds. The serial and PIN show on screen and come by text.</p></li>
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="row"><span style="display:flex;gap:6px"><i class="dot mtn"></i><i class="dot telecel"></i><i class="dot airteltigo"></i></span><span class="chip">GH₵10.00</span></div><div class="row"><span>To 024 ••• 4567</span><span>Any network</span></div></div>
        <h3>Airtime<span class="svc-badge" data-badge="airtime" hidden></span></h3><p>Top up any MTN, Telecel or AirtelTigo number, one at a time or for your whole team.</p></li>
      <li class="feat reveal"><div class="mini" aria-hidden="true"><div class="mb mono">POST /v1/sms/send</div><div class="row mono"><span>→ 202 Accepted</span><span class="chip ok">${I.check}queued</span></div></div>
        <h3>SMS API</h3><p>Send, schedule and check delivery from your own website or system with a simple REST API.</p></li>
    </ul>
  </div>
</section>

<section class="sec alt" aria-labelledby="uc-h">
  <div class="container">
    <div class="sec-head center reveal">
      <p class="eyebrow">Who it’s for</p>
      <h2 class="h2" id="uc-h">One platform, every kind of message</h2>
    </div>
    ${tabs(
      'uc',
      'Use cases',
      USE_CASES.map((u) => ({
        id: u.id,
        tab: u.tab,
        heading: u.tab,
        panel: `<div class="uc"><div><h4>${u.title}</h4><ul>${u.points.map((p) => `<li>${I.check}<span>${p}</span></li>`).join('')}</ul></div>
          <figure class="sms" style="margin:0"><figcaption class="from"><span class="avatar" aria-hidden="true">${esc(u.sender.slice(0, 2))}</span><span>${esc(u.sender)}<small>Sample message</small></span></figcaption><p>${esc(u.msg)}</p></figure></div>`,
      })),
    )}
  </div>
</section>

<section class="sec" aria-labelledby="dev-h">
  <div class="container dev">
    <div class="reveal">
      <p class="eyebrow">For developers</p>
      <h2 class="h2" id="dev-h">Your first SMS in a few lines of code</h2>
      <p class="lead">A clean REST API with the same units and prices as the app. Safe retries with idempotency keys, clear errors, and delivery status for every message.</p>
      <ul>
        <li>${I.check}<span>Send, personalise and schedule messages</span></li>
        <li>${I.check}<span>Check balances and top up by API</span></li>
        <li>${I.check}<span>Test and live keys, managed in the app</span></li>
      </ul>
      <div class="ctas"><a class="btn primary" href="/developers">Read the API docs ${I.arrow}</a><a class="btn outline" href="/api">Get an API key</a></div>
    </div>
    <div class="code reveal" id="code-box">
      <div class="code-top">
        <div class="tablist" role="tablist" aria-label="Language">${samples
          .map((s, i) => `<button type="button" role="tab" id="code-t-${s.id}" aria-controls="code-p-${s.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${s.tab}</button>`)
          .join('')}</div>
        <button type="button" class="copy" data-copy="code-box" hidden>Copy</button>
      </div>
      ${samples.map((s, i) => `<div class="code-panel${i === 0 ? ' active' : ''}" role="tabpanel" id="code-p-${s.id}" aria-labelledby="code-t-${s.id}" tabindex="0"><h3 class="panel-h">${s.tab}</h3><pre><code>${esc(s.code)}</code></pre></div>`).join('')}
    </div>
  </div>
</section>

<section class="sec alt" aria-labelledby="how-h">
  <div class="container">
    <div class="sec-head center reveal">
      <p class="eyebrow">How it works</p>
      <h2 class="h2" id="how-h">Start sending in four steps</h2>
    </div>
    <ol class="steps">
      <li class="reveal"><span class="ic">${I.user}</span><h3>Create an account</h3><p>Free, in about a minute. No contract.</p></li>
      <li class="reveal"><span class="ic">${I.wallet}</span><h3>Top up</h3><p>Buy SMS units with Mobile Money or card.</p></li>
      <li class="reveal"><span class="ic">${I.send}</span><h3>Send</h3><p>Write once, pick your contacts, send now or later.</p></li>
      <li class="reveal"><span class="ic">${I.chart}</span><h3>Track</h3><p>See delivery for every message in your history.</p></li>
    </ol>
  </div>
</section>

<section class="sec" aria-labelledby="trust-h">
  <div class="container">
    <div class="sec-head center reveal">
      <p class="eyebrow">Our promise</p>
      <h2 class="h2" id="trust-h">Your money is safe with us</h2>
    </div>
    <div data-live="home-stats" hidden></div>
    <ul class="guar">
      <li class="reveal"><span class="ic">${I.refund}</span><h3>Failed SMS refunded</h3><p>Units for messages the network refuses go straight back to your wallet.</p></li>
      <li class="reveal"><span class="ic">${I.check}</span><h3>Data delivered or refunded</h3><p>Not delivered within 24 hours of payment? You get your money back automatically.</p></li>
      <li class="reveal"><span class="ic">${I.shield}</span><h3>Secure payments</h3><p>Mobile Money or card through Paystack. We never see your card details or MoMo PIN.</p></li>
      <li class="reveal"><span class="ic">${I.pin}</span><h3>Real local support</h3><p>A team in <span data-biz="address">${B.address}</span> who answer by phone, email or WhatsApp.</p></li>
    </ul>
    <div class="support reveal">
      <p>${I.chat}Questions about sending, Sender IDs or an order? Talk to us.</p>
      <div class="acts">
        <a class="btn soft sm" data-wa href="https://wa.me/${waDefault}" rel="noopener">${I.chat}WhatsApp</a>
        <a class="btn outline sm" data-biz-tel href="tel:${tel}">${I.call}<span data-biz="phone">${B.phone}</span></a>
        <a class="btn outline sm" data-biz-mail href="mailto:${B.email}">${I.mail}Email us</a>
        <a class="btn wach sm" data-wach-wrap data-wach href="${B.whatsappChannel}" target="_blank" rel="noopener noreferrer">${I.chat}Follow our Channel</a>
      </div>
    </div>
    <div data-live="home-quotes" data-check hidden></div>
  </div>
</section>

<section class="sec alt" aria-labelledby="faq-h">
  <div class="container">
    <div class="sec-head center reveal"><p class="eyebrow">FAQ</p><h2 class="h2" id="faq-h">Questions, answered</h2></div>
    <div class="faq">
      ${HOME_FAQ.map((f) => `<details><summary>${f.q}</summary><p>${f.a.replace('/developers', '<a href="/developers">/developers</a>')}</p></details>`).join('\n      ')}
    </div>
  </div>
</section>

<section class="sec cta-band" aria-labelledby="cta-h" style="padding-bottom:0">
  <div class="container">
    <div class="cta-box reveal">
      <div><h2 id="cta-h">Ready to reach everyone?</h2><p>Create a free account in a minute, or buy data right now.</p></div>
      <div class="ctas"><a class="btn gold" href="/signup">Create free account ${I.arrow}</a><a class="btn light" href="/data">Buy data</a></div>
    </div>
  </div>
</section>

<script type="application/json" id="pj-pricing" data-live="json-pricing" data-pending>null</script>
<script type="application/json" id="pj-catalog" data-live="json-catalog" data-pending>null</script>`;

  // Sends signed-in visitors on to the app. The flag holds no account data.
  const redirect = `try{if(localStorage.getItem('pj_signed_in')==='1'&&!/[?&]home\\b/.test(location.search))location.replace('/dashboard')}catch(e){}`;

  return renderPublicPage({
    path: '/',
    title: 'Home',
    fullTitle: 'ProfJero Connect: Bulk SMS, Data Bundles and SMS API in Ghana',
    description: 'Send bulk and personalised SMS from your own Sender ID, buy MTN, Telecel and AirtelTigo data bundles without an account, and connect your systems with an SMS API. Pay with Mobile Money or card.',
    siteUrl: opts.siteUrl,
    apiUrl: opts.apiUrl,
    bare: true,
    jsonLd: [
      organizationLd(opts.siteUrl),
      { '@context': 'https://schema.org', '@type': 'WebSite', '@id': `${opts.siteUrl}/#website`, name: 'ProfJero Connect', url: `${opts.siteUrl}/`, inLanguage: 'en-GH', publisher: { '@id': `${opts.siteUrl}/#organization` } },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: HOME_FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
      },
    ],
    main,
    extraCss: HOME_CSS,
    extraScript: redirect,
    scripts: ['/home.js'],
    bodyApi: opts.apiUrl,
  });
}

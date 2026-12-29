/**
 * Terms of Service and Privacy Policy, built into plain HTML files at build
 * time (terms.html, privacy.html) so they can be read without JavaScript
 * and by search engines.
 *
 * Business details (name, address, phone, email, registration number) are
 * written in from the defaults and then refreshed in the browser from
 * GET /public/business, so a change in admin → Settings → General shows up
 * without a rebuild. The registration number line stays hidden until set.
 */
import { BUSINESS_DEFAULTS, businessDisplayName, intlPhone } from '../../../packages/shared/src/lib/business.ts';
import { SITE_CSS, HEAD_SCRIPT, SITE_SCRIPT, siteHeader, siteFooter } from './siteShell.ts';

export const LEGAL_LAST_UPDATED = '21 December 2026';

type Kind = 'terms' | 'privacy';

interface Section {
  id: string;
  title: string;
  /** HTML (trusted, written here). */
  body: string;
}

const B = BUSINESS_DEFAULTS;
const biz = (key: 'legalName' | 'tradingName' | 'address' | 'phone' | 'email', fallback: string) =>
  `<span data-biz="${key}">${fallback}</span>`;
const who = `${biz('legalName', B.legalName)} (trading as ${biz('tradingName', B.tradingName)})`;
const email = `<a data-biz-mail href="mailto:${B.email}">${biz('email', B.email)}</a>`;
const phone = `<a data-biz-tel href="tel:${B.phone}">${biz('phone', B.phone)}</a>`;
/**
 * The registration number is left out of the HTML entirely until it is set
 * (an empty placeholder), so no stray words or punctuation show in readers,
 * translators or proxy browsers that ignore `hidden`. The script fills it
 * in the style each spot needs.
 */
const regLine = `<span data-biz-reg="sentence"></span>`;
const regAddressLine = `<span data-biz-reg="line"></span>`;

function contactBlock(): string {
  return `<address>
    <strong>${who}</strong><br />
    ${biz('address', B.address)}<br />
    Phone: ${phone}<br />
    Email: ${email}${regAddressLine}
  </address>`;
}

const TERMS: Section[] = [
  {
    id: 'about',
    title: '1. About these terms',
    body: `<p>These Terms of Service ("Terms") are an agreement between you and ${who} ("we", "us"), the operator of the ProfJero Connect platform at profjeroconnect.pages.dev, its customer app, its application programming interface (API) and related services (together, the "Services").${regLine}</p>
    <p>By creating an account, buying a data bundle, or using the Services in any other way, you agree to these Terms and to our <a href="/privacy">Privacy Policy</a>. If you use the Services for a business or organisation, you confirm that you may accept these Terms on its behalf. If you do not agree, do not use the Services.</p>`,
  },
  {
    id: 'services',
    title: '2. Our services',
    body: `<ul>
      <li><strong>Bulk SMS</strong>: sending text messages to your recipients from an approved Sender ID, through the customer app or our API, paid for with prepaid SMS units.</li>
      <li><strong>Data bundles</strong>: buying mobile data bundles for MTN, Telecel and AirtelTigo numbers in Ghana, with or without an account.</li>
      <li><strong>SMS API</strong>: programmatic access to sending, scheduling, balance, pricing and payments for developers.</li>
    </ul>
    <p>We deliver messages and bundles through licensed third-party providers and the mobile networks. We may add, change or withdraw features, and we will give reasonable notice of changes that materially reduce what you have paid for.</p>`,
  },
  {
    id: 'eligibility',
    title: '3. Eligibility and your account',
    body: `<ul>
      <li>You must be at least 18 years old and able to enter a binding contract under the laws of Ghana.</li>
      <li>Give accurate details when you sign up and keep them up to date, including your organisation name where you send on behalf of a business.</li>
      <li>Keep your password and sign-in links secure. You are responsible for everything done through your account until you tell us it has been compromised.</li>
      <li>One person or organisation may hold more than one account only with our agreement.</li>
    </ul>`,
  },
  {
    id: 'units',
    title: '4. SMS units',
    body: `<ul>
      <li><strong>1 unit = 1 SMS page delivered to 1 recipient.</strong> A page is up to 160 standard (GSM) characters, or 70 characters if the message contains special characters such as emoji. Longer messages use more pages: 153 or 67 characters per page respectively.</li>
      <li>Units are prepaid and <strong>do not expire</strong>.</li>
      <li>Units are charged when a message is accepted for delivery. Units for messages the network or our provider refuses are returned to your wallet automatically.</li>
      <li>Units cannot be exchanged for cash, transferred between accounts, or refunded, except where Ghanaian law requires a refund or we made an error (for example, charging you twice).</li>
      <li>If your account is closed, unused units are not refunded, except where the law requires it or where we close your account without cause, in which case we refund the unused units you paid for (see <a href="#suspension">section 9</a>).</li>
      <li>Prices for packages and custom amounts are shown in the app before you pay and may change; a change never affects units you have already bought.</li>
    </ul>`,
  },
  {
    id: 'payments',
    title: '5. Payments and service charge',
    body: `<ul>
      <li>Payments are processed by our payment partner, Paystack, by card or Mobile Money. We never see or store your full card number or Mobile Money PIN.</li>
      <li><strong>A service charge applies to payments.</strong> It is added to the price of your purchase and shown as part of the total on the payment page before you confirm. By completing the payment you agree to the total shown.</li>
      <li>Your wallet is credited, or your data bundle is sent, only after Paystack confirms the payment to us. A payment that is not completed is closed and nothing is charged.</li>
      <li>If you are charged but your purchase is not delivered, contact us with your payment reference and we will investigate and put it right.</li>
    </ul>`,
  },
  {
    id: 'data',
    title: '6. Data bundles: delivery and refunds',
    body: `<ul>
      <li>Check the recipient number and network before paying. We send the bundle to the number you enter; we cannot recover a bundle sent to a wrong number you provided.</li>
      <li>Most bundles are delivered within minutes. If delivery is delayed (for example, a provider or network outage), your order is placed <strong>on hold</strong> and we keep trying to deliver it.</li>
      <li>If an order still has not been delivered <strong>24 hours after your payment</strong>, it is cancelled and <strong>refunded in full</strong> to the card or Mobile Money account you paid with. Your bank or network may take a few working days to show the refund.</li>
      <li>We never refund an order that has been delivered, and we check with our provider before refunding so a bundle is never both delivered and refunded.</li>
      <li>You can follow any order on the order page or by tracking it with your phone number or order ID.</li>
    </ul>`,
  },
  {
    id: 'acceptable-use',
    title: '7. Acceptable use of SMS',
    body: `<p>You are responsible for every message sent from your account and its content. You must comply with the Electronic Communications Act, 2008 (Act 775), the Electronic Transactions Act, 2008 (Act 772), the Data Protection Act, 2012 (Act 843) and the rules and directives of the National Communications Authority (NCA), including those on unsolicited messages. In particular you must:</p>
    <ul>
      <li>send only to people who have agreed to receive your messages, keep a record of that consent, and stop messaging anyone who asks you to;</li>
      <li>identify yourself: use a Sender ID that genuinely represents you or your organisation, and never one that imitates a bank, a mobile network, a government body or another business;</li>
      <li>avoid sending marketing messages at unreasonable hours;</li>
      <li>never send fraud, phishing, scams, requests for PINs or passwords, threats, hate speech, adult content, unlicensed gambling or lottery promotions, or anything else unlawful;</li>
      <li>never use the Services to collect or process personal data you have no lawful basis to use.</li>
    </ul>
    <p>We may screen messages before sending and block those that break these rules, and our providers and the networks apply their own filters. Units for blocked messages are not charged. Sender IDs are reviewed by us and approved by the networks; we may refuse, suspend or withdraw a Sender ID that is misleading or misused.</p>`,
  },
  {
    id: 'api',
    title: '8. API keys',
    body: `<ul>
      <li>Keep your secret API keys confidential and use them only from your own servers, never in apps or web pages that others can inspect.</li>
      <li>You are responsible for all activity made with your keys. Revoke a key immediately in the app if you think it has been exposed, and tell us.</li>
      <li>Respect the rate limits in our <a href="/developers">developer documentation</a>. We may throttle or block traffic that threatens the stability of the Services.</li>
    </ul>`,
  },
  {
    id: 'suspension',
    title: '9. Suspension and closing your account',
    body: `<p>We may suspend or close your account, block a Sender ID or API key, or hold a send, without prior notice, if we reasonably believe you have broken these Terms or the law, if a regulator, network or provider requires it, or to protect our recipients, customers or systems. Where we can, we will tell you why and give you a chance to respond.</p>
    <p>You may stop using the Services at any time and ask us to close your account. Unused units are not refundable on closure except where the law requires it or where we close your account without cause, in which case we will refund unused units you paid for.</p>`,
  },
  {
    id: 'liability',
    title: '10. Our responsibility to you',
    body: `<ul>
      <li>We work hard to keep the Services available and to deliver every message and bundle, but delivery depends on third-party providers, the mobile networks and the recipient's phone. We do not guarantee that every message will be delivered or delivered at a particular time.</li>
      <li>To the extent the law allows, we are not liable for indirect or consequential losses (such as lost profits or business opportunities), or for losses caused by events outside our reasonable control, by your content, or by your breach of these Terms.</li>
      <li>To the extent the law allows, our total liability for any claim relating to the Services is limited to the amount you paid us in the three months before the claim arose.</li>
      <li>Nothing in these Terms limits any right you have as a consumer that cannot be excluded under Ghanaian law, or our liability for fraud or for death or injury caused by our negligence.</li>
    </ul>
    <p>You agree to compensate us for losses we suffer because of messages you send in breach of these Terms or the law, including fines and third-party claims.</p>`,
  },
  {
    id: 'changes',
    title: '11. Changes to these terms',
    body: `<p>We may update these Terms, for example to reflect new features or legal requirements. We will post the new version here with a new "Last updated" date and, for significant changes, tell account holders by email or in the app at least 14 days before they take effect. Continuing to use the Services after that means you accept the updated Terms.</p>`,
  },
  {
    id: 'law',
    title: '12. Governing law and disputes',
    body: `<p>These Terms are governed by the laws of the Republic of Ghana. If you have a complaint, please contact us first so we can try to resolve it. Any dispute we cannot resolve together will be decided by the courts of Ghana.</p>`,
  },
  {
    id: 'contact',
    title: '13. Contact us',
    body: contactBlock(),
  },
];

const PRIVACY: Section[] = [
  {
    id: 'who',
    title: '1. Who we are',
    body: `<p>${who} ("we", "us") runs the ProfJero Connect platform and is the data controller for the personal data described here, under the Data Protection Act, 2012 (Act 843).${regLine} This policy explains what we collect, why, who we share it with and your rights. It applies to our website, customer app, API and data bundle shop.</p>`,
  },
  {
    id: 'collect',
    title: '2. What we collect',
    body: `<ul>
      <li><strong>Account details</strong>: your name, email address, phone number, organisation name, password (stored only in encrypted form by our sign-in provider) and settings.</li>
      <li><strong>Your contacts and messages</strong>: phone numbers, names, birthdays and other fields you upload, contact groups, message text, Sender IDs and delivery reports.</li>
      <li><strong>Purchases</strong>: SMS top-ups and data bundle orders, the recipient number for each bundle, amounts, payment references and status. Card and Mobile Money details are entered with Paystack, not with us; Paystack tells us only whether the payment succeeded.</li>
      <li><strong>Guest data purchases</strong>: the recipient number and, if you give it, an email address for your receipt.</li>
      <li><strong>Technical data</strong>: IP address, browser and device type, the pages and API endpoints used, error reports, and security events such as failed sign-ins, used to keep the Services secure and working.</li>
      <li><strong>Support messages</strong>: what you tell us when you contact us.</li>
    </ul>`,
  },
  {
    id: 'use',
    title: '3. Why we use it',
    body: `<ul>
      <li>To provide the Services you ask for: sending your messages, delivering bundles, crediting your wallet and showing your history (performance of our contract with you).</li>
      <li>To take payments, keep accounts and records, and meet our legal and tax obligations (legal obligation).</li>
      <li>To keep the platform secure, prevent fraud and spam, screen messages against our content rules, and enforce our <a href="/terms">Terms</a> (legitimate interests).</li>
      <li>To send you service messages such as receipts, delivery and Sender ID updates, low-balance alerts and important changes. We send marketing only if you agree, and you can opt out at any time.</li>
    </ul>
    <p>When you upload contacts and send messages, you decide who receives them and why; for that data you are the data controller and we process it on your behalf. You must have a lawful basis, usually consent, to message each recipient.</p>`,
  },
  {
    id: 'share',
    title: '4. Who we share it with',
    body: `<p>We do not sell personal data. We share it only with service providers who help us run the Services, under contracts that require them to protect it and use it only for us:</p>
    <ul>
      <li><strong>SMS delivery</strong>: our SMS gateway provider and the mobile networks (recipient numbers, message text and Sender ID).</li>
      <li><strong>Data bundles</strong>: our data bundle provider and the mobile networks (recipient number and bundle).</li>
      <li><strong>Payments</strong>: Paystack (your email, the amount and the payment reference).</li>
      <li><strong>Hosting and infrastructure</strong>: Google Firebase (sign-in and database) and Cloudflare (hosting and network).</li>
      <li><strong>Email</strong>: our email service, to send receipts and notifications.</li>
    </ul>
    <p>We may also disclose data where the law requires it, to a regulator such as the NCA or the Data Protection Commission, or to protect the rights, safety or property of our users, the public or us.</p>`,
  },
  {
    id: 'transfers',
    title: '5. Storage outside Ghana',
    body: `<p>Some of our providers store or process data on servers outside Ghana. Where that happens we rely on providers that apply strong security and contractual protections, as Act 843 requires.</p>`,
  },
  {
    id: 'retention',
    title: '6. How long we keep it',
    body: `<ul>
      <li>Account details, contacts and message history: for as long as your account is open, so you can use them in the app. When you close your account or ask us to delete it, we delete them within 90 days, except what we must keep by law.</li>
      <li>Payment and order records: for 6 years, to meet accounting and tax requirements.</li>
      <li>Technical monitoring events (such as error reports and security events): usually 7 days.</li>
      <li>Records of administrative actions taken by our staff: for as long as needed to keep the platform accountable and secure.</li>
    </ul>`,
  },
  {
    id: 'security',
    title: '7. How we protect it',
    body: `<p>We use encryption in transit (HTTPS), access controls with roles for our staff, hashed API keys, audit logs of administrative actions, and regular testing. No system is perfectly secure; if a breach affects your personal data, we will notify you and the Data Protection Commission as the law requires.</p>`,
  },
  {
    id: 'rights',
    title: '8. Your rights',
    body: `<p>Under Act 843 you can ask us to:</p>
    <ul>
      <li>tell you whether we hold personal data about you and give you a copy;</li>
      <li>correct data that is wrong or incomplete;</li>
      <li>delete data we no longer have a reason to keep, or stop using it for a particular purpose;</li>
      <li>stop sending you marketing.</li>
    </ul>
    <p>Contact us using the details below. We will reply within 21 days. If you received a message sent by one of our customers, contact that sender first; we will help where we can. You may also complain to the Data Protection Commission of Ghana.</p>`,
  },
  {
    id: 'cookies',
    title: '9. Cookies and local storage',
    body: `<p>We use your browser's storage only for things the Services need: keeping you signed in, remembering your settings such as dark mode, and noticing a new version of the app. We do not use advertising cookies or sell browsing data.</p>`,
  },
  {
    id: 'children',
    title: '10. Children',
    body: `<p>The Services are not for children under 18 and we do not knowingly collect their personal data as account holders.</p>`,
  },
  {
    id: 'changes',
    title: '11. Changes to this policy',
    body: `<p>We may update this policy. We will post the new version here with a new "Last updated" date and tell account holders about significant changes by email or in the app.</p>`,
  },
  {
    id: 'contact',
    title: '12. Contact us',
    body: contactBlock(),
  },
];

const PAGES: Record<Kind, { title: string; description: string; intro: string; sections: Section[] }> = {
  terms: {
    title: 'Terms of Service',
    description: 'The terms for using ProfJero Connect bulk SMS, data bundles and SMS API in Ghana: units, payments, refunds and acceptable use.',
    intro: 'Please read these terms carefully. They explain how our bulk SMS, data bundle and API services work, what you can expect from us, and what we expect from you.',
    sections: TERMS,
  },
  privacy: {
    title: 'Privacy Policy',
    description: 'How ProfJero Connect collects, uses, shares and protects personal data under Ghana’s Data Protection Act, 2012 (Act 843).',
    intro: 'This policy explains what personal data we collect when you use ProfJero Connect, why we use it, who we share it with and the rights you have.',
    sections: PRIVACY,
  },
};

const CSS = `
.wrap{max-width:1100px;margin:0 auto;padding:32px 24px 56px;display:grid;grid-template-columns:240px 1fr;gap:32px}
@media (max-width:820px){.wrap{grid-template-columns:1fr;gap:16px;padding:20px 16px 40px}}
.wrap.single{grid-template-columns:1fr}
aside.toc{position:sticky;top:88px;align-self:start;font-size:14px}
@media (max-width:820px){aside.toc{position:static}}
aside.toc h2{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:0 0 8px}
aside.toc ol{list-style:none;margin:0;padding:0;border-left:2px solid var(--line)}
aside.toc li a{display:block;padding:4px 0 4px 12px;color:var(--muted);text-decoration:none}
aside.toc li a:hover{color:var(--brand)}
article{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:32px clamp(18px,4vw,44px);min-width:0;box-shadow:var(--shadow)}
h1{font-size:clamp(28px,4vw,40px);line-height:1.15;margin:0 0 8px;letter-spacing:-.025em}
.meta{color:var(--muted);font-size:14px;margin:0 0 18px}
.intro{background:var(--soft);border-radius:12px;padding:14px 16px;margin:0 0 8px;color:var(--brand-ink)}
section{scroll-margin-top:88px}
h2.sec{font-size:20px;margin:32px 0 8px;letter-spacing:-.01em}
p,li{color:var(--text)}
ul{padding-left:22px}li{margin:4px 0}
address{font-style:normal;background:var(--soft);border-radius:12px;padding:14px 16px;line-height:1.8}
@media print{aside.toc{display:none}.wrap{display:block}article{border:0;box-shadow:none}}
`;

/** Fills in the live business details (Settings → General). */
function liveScript(apiUrl: string): string {
  if (!apiUrl) return '';
  return `<script>
(function(){
  try{
    fetch(${JSON.stringify(apiUrl.replace(/\/+$/, '') + '/public/business')}).then(function(r){return r.ok?r.json():null}).then(function(d){
      var b=d&&d.business; if(!b) return;
      var clean=function(v){return String(v||'').trim().replace(/[.\s]+$/,'');};
      document.querySelectorAll('[data-biz]').forEach(function(el){var v=clean(b[el.getAttribute('data-biz')]); if(v) el.textContent=v;});
      document.querySelectorAll('[data-biz-mail]').forEach(function(el){if(b.email) el.setAttribute('href','mailto:'+b.email);});
      document.querySelectorAll('[data-biz-tel]').forEach(function(el){if(b.phone) el.setAttribute('href','tel:'+b.phone.replace(/\\s+/g,''));});
      if(b.whatsapp) document.querySelectorAll('a[data-wa]').forEach(function(el){el.setAttribute('href','https://wa.me/'+b.whatsapp);});
      if('whatsappChannel' in b){
        var c=typeof b.whatsappChannel==='string'?b.whatsappChannel:'';
        var ch=c.indexOf('https://whatsapp.com/channel/')===0||c.indexOf('https://www.whatsapp.com/channel/')===0?c:null;
        document.querySelectorAll('a[data-wach]').forEach(function(el){if(ch) el.setAttribute('href',ch);});
        document.querySelectorAll('[data-wach-wrap]').forEach(function(el){el.hidden=!ch;el.style.display=ch?'':'none';});
      }
      var reg=clean(b.registrationNumber);
      if(reg) document.querySelectorAll('[data-biz-reg]').forEach(function(el){
        var k=el.getAttribute('data-biz-reg');
        if(k==='line'){el.textContent='';el.appendChild(document.createElement('br'));el.appendChild(document.createTextNode('Business registration number: '+reg));}
        else el.textContent=k==='short'?' · Reg. no. '+reg:' Business registration number: '+reg+'.';
      });
    }).catch(function(){});
  }catch(e){}
})();
</script>
<script>
(function(){
  try{
    var m=/[?&]theme_preview=([a-z_]+)/.exec(location.search);
    fetch(${JSON.stringify(apiUrl.replace(/\/+$/, '') + '/public/theme')}+(m?'?preview='+m[1]:'')).then(function(r){return r.ok?r.json():null;}).then(function(d){
      if(!d||!d.theme) return;
      window.pjSeasonTheme=d.theme;
      var s=document.createElement('script');s.src='/season.js';s.defer=true;document.head.appendChild(s);
    }).catch(function(){});
  }catch(e){}
})();
</script>
<script>
(function(){
  try{
    var api=${JSON.stringify(apiUrl.replace(/\/+$/, ''))};
    var S=function(a){try{return a.frequency==='once'&&a.level!=='urgent'?localStorage:sessionStorage;}catch(e){return null;}};
    var K=function(a){return 'pjc.ann.'+a.id+'.'+a.rev;};
    var gone=function(a){try{var s=S(a);return !!s&&s.getItem(K(a))==='1';}catch(e){return false;}};
    var hide=function(a){try{var s=S(a);if(s)s.setItem(K(a),'1');}catch(e){}};
    var t=function(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
    var closeLabel=function(a){if(a.kind==='popup'&&a.level==='urgent')return 'I understand';var c=(a.closeText||'').trim();return c||(a.kind==='update'?'Later':'Got it');};
    var link=function(a,cls){if(!a.buttonText||!a.buttonUrl)return null;var l=t('a',cls,a.buttonText);l.href=a.buttonUrl;if(/^https:/i.test(a.buttonUrl)){l.target='_blank';l.rel='noopener noreferrer';}return l;};
    fetch(api+'/public/announcements').then(function(r){return r.ok?r.json():null;}).then(function(d){
      var list=(d&&d.announcements)||[];
      list=list.filter(function(a){return a.audience!=='signed_in';});
      var rank={urgent:0,warning:1,info:2};
      var banners=list.filter(function(a){return a.kind==='banner'&&(a.level==='urgent'||!gone(a));}).sort(function(x,y){return rank[x.level]-rank[y.level];}).slice(0,3);
      if(banners.length){
        var box=t('div','pj-ann');
        banners.forEach(function(a){
          var b=t('div','pj-ann-bar pj-ann-'+a.level);b.setAttribute('role','region');b.setAttribute('aria-label','Announcement: '+a.title);
          var p=t('p');p.appendChild(t('strong','',a.title));if(a.message)p.appendChild(t('span','',a.message));b.appendChild(p);
          var l=link(a,'pj-ann-link');if(l)b.appendChild(l);
          if(a.level!=='urgent'&&a.closeText){var ct=t('button','pj-ann-link pj-ann-close',closeLabel(a));ct.type='button';ct.onclick=function(){hide(a);b.remove();};b.appendChild(ct);}
          if(a.level!=='urgent'){var x=t('button','pj-ann-x','\\u00d7');x.type='button';x.setAttribute('aria-label','Dismiss "'+a.title+'"');x.onclick=function(){hide(a);b.remove();};b.appendChild(x);}
          box.appendChild(b);
        });
        document.body.appendChild(box);
      }
      var shown=false;try{shown=sessionStorage.getItem('pjc.ann.popupShown')==='1';}catch(e){}
      if(shown||/^\\/(pricing|data|checkers)(\\/|$)/.test(location.pathname))return;
      var pop=list.filter(function(a){return a.kind==='popup'&&!gone(a);}).sort(function(x,y){return rank[x.level]-rank[y.level];})[0];
      if(!pop||typeof HTMLDialogElement==='undefined')return;
      setTimeout(function(){
        try{sessionStorage.setItem('pjc.ann.popupShown','1');}catch(e){}
        var dlg=t('dialog','pj-ann-pop');dlg.setAttribute('aria-labelledby','pj-ann-t');
        dlg.appendChild(t('span','pj-ann-pill',pop.level==='urgent'?'Important':pop.level==='warning'?'Notice':'New'));
        var h=t('h2','',pop.title);h.id='pj-ann-t';dlg.appendChild(h);
        if(pop.message)dlg.appendChild(t('p','',pop.message));
        var row=t('div','pj-ann-row');
        var close=function(){hide(pop);dlg.close();dlg.remove();};
        var xb=t('button','pj-ann-x pj-ann-popx','\\u00d7');xb.type='button';xb.setAttribute('aria-label','Close "'+pop.title+'"');xb.onclick=function(){close();};dlg.appendChild(xb);
        var no=t('button','pj-ann-btn',closeLabel(pop));no.type='button';no.onclick=close;row.appendChild(no);
        var go=link(pop,'pj-ann-btn pj-ann-pri');if(go){go.addEventListener('click',function(){hide(pop);});row.appendChild(go);}
        dlg.appendChild(row);
        dlg.addEventListener('cancel',function(e){e.preventDefault();close();});
        document.body.appendChild(dlg);dlg.showModal();
      },1500);
    }).catch(function(){});
  }catch(e){}
})();
</script>`;
}

/** Shared layout for the static public pages (Terms, Privacy, Pricing). */
export interface PublicPageOptions {
  path: string;
  title: string;
  description: string;
  siteUrl: string;
  apiUrl: string;
  /** JSON-LD objects for this page. */
  jsonLd: unknown[];
  /** Left-hand "On this page" links; omitted → single column. */
  toc?: Array<{ id: string; label: string }>;
  /** Trusted HTML for <main>. */
  main: string;
  extraCss?: string;
  /** Trusted inline script (without <script> tags). */
  extraScript?: string;
  /** Full <title> override (the home page doesn't use "X · ProfJero Connect"). */
  fullTitle?: string;
  /** Full-width page (the home page): <main> is not wrapped in the reading column. */
  bare?: boolean;
  /** Extra deferred script files (same origin). */
  scripts?: string[];
  /** API base the page's own script may call (written to <body data-api>). */
  bodyApi?: string;
}

/** Home › Page, for every public page except the home page. */
export function breadcrumbLd(siteUrl: string, path: string, name: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
      { '@type': 'ListItem', position: 2, name, item: `${siteUrl}${path}` },
    ],
  };
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function renderPublicPage(o: PublicPageOptions): string {
  const url = `${o.siteUrl}${o.path}`;
  const fullTitle = escAttr(o.fullTitle ?? `${o.title} · ProfJero Connect`);
  const description = escAttr(o.description);
  const jsonLd = o.path === '/' ? o.jsonLd : [...o.jsonLd, breadcrumbLd(o.siteUrl, o.path, o.title)];
  const toc = o.toc?.length
    ? `<aside class="toc" aria-label="On this page">
    <h2>On this page</h2>
    <ol>${o.toc.map((t) => `<li><a href="#${t.id}">${t.label}</a></li>`).join('')}</ol>
  </aside>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${fullTitle}</title>
<meta name="description" content="${description}" />
<link rel="canonical" href="${url}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="ProfJero Connect" />
<meta property="og:locale" content="en_GH" />
<meta property="og:title" content="${fullTitle}" />
<meta property="og:description" content="${description}" />
<meta property="og:url" content="${url}" />
<meta property="og:image" content="${o.siteUrl}/og-image.jpg" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="ProfJero Connect: bulk SMS, data bundles and an SMS API for Ghana" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${fullTitle}" />
<meta name="twitter:description" content="${description}" />
<meta name="twitter:image" content="${o.siteUrl}/og-image.jpg" />
<meta name="theme-color" content="#0a2a6b" />
<link rel="icon" href="/favicon.ico" sizes="any" />
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/site.webmanifest" />
<link rel="preload" href="/fonts/inter-var-latin.woff2" as="font" type="font/woff2" crossorigin />
<script>${HEAD_SCRIPT}</script>
${jsonLd.map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`).join('\n')}
<style>${SITE_CSS}${o.bare ? '' : CSS}${o.extraCss ?? ''}</style>
</head>
<body${o.bodyApi ? ` data-api="${escAttr(o.bodyApi)}"` : ''}>
<a class="skip" href="#content">Skip to content</a>
${siteHeader(o.path)}
${
  o.bare
    ? `<main id="content">
${o.main}
</main>`
    : `<div class="wrap${toc ? '' : ' single'}">
  ${toc}
  <main id="content">
    ${o.main}
  </main>
</div>`
}
${siteFooter()}
${liveScript(o.apiUrl)}
<script>${SITE_SCRIPT}</script>
${o.extraScript ? `<script>${o.extraScript}</script>` : ''}
${(o.scripts ?? []).map((src) => `<script src="${src}" defer></script>`).join('\n')}
</body>
</html>
`;
}

export const ORGANIZATION_LD = {
  '@type': 'Organization',
  name: businessDisplayName(B),
  email: B.email,
  telephone: intlPhone(B.phone),
  address: { '@type': 'PostalAddress', addressLocality: 'Cape Coast', addressCountry: 'GH' },
};

export function renderLegalPage(kind: Kind, opts: { apiUrl: string; siteUrl: string }): string {
  const page = PAGES[kind];
  const other = kind === 'terms' ? { href: '/privacy', label: 'Privacy Policy' } : { href: '/terms', label: 'Terms of Service' };
  const body = page.sections.map((s) => `<section id="${s.id}" aria-labelledby="${s.id}-h"><h2 class="sec" id="${s.id}-h">${s.title}</h2>${s.body}</section>`).join('\n');
  return renderPublicPage({
    path: `/${kind}`,
    title: page.title,
    description: page.description,
    siteUrl: opts.siteUrl,
    apiUrl: opts.apiUrl,
    jsonLd: [{ '@context': 'https://schema.org', '@type': 'WebPage', name: `${page.title} · ProfJero Connect`, url: `${opts.siteUrl}/${kind}`, dateModified: '2026-12-21', publisher: ORGANIZATION_LD }],
    toc: page.sections.map((s) => ({ id: s.id, label: s.title.replace(/^\d+\.\s*/, '') })),
    main: `<article>
      <h1>${page.title}</h1>
      <p class="meta">Last updated: ${LEGAL_LAST_UPDATED} · <a href="${other.href}">${other.label}</a></p>
      <p class="intro">${page.intro}</p>
      ${body}
    </article>`,
  });
}

export const LEGAL_KINDS: Kind[] = ['terms', 'privacy'];

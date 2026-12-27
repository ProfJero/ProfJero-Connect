/**
 * /check-number: "Has MTN approved my number for data bundles?" A plain
 * HTML page built at build time, with a small script that asks the API.
 * No purchase, no provider names. The API allows 5 checks per visitor
 * every 10 minutes and caches answers.
 */
import { renderPublicPage } from './legalPages.ts';

const CSS = `
#content,#content article{min-width:0;max-width:100%}
.chk,.chk .row,.res{min-width:0;max-width:100%;box-sizing:border-box}
.chk{background:var(--soft);border-radius:16px;padding:20px;margin:20px 0;max-width:560px}
.chk label{display:block;font-weight:600;margin-bottom:8px}
.chk .row{display:flex;gap:10px;flex-wrap:wrap}
.chk input{flex:1 1 220px;min-width:0;font:inherit;font-size:16px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink)}
.chk input:focus{outline:2px solid var(--brand);outline-offset:1px}
.chk button{font:inherit;font-weight:700;padding:12px 18px;border:0;border-radius:10px;background:var(--brand);color:#fff;cursor:pointer}
.chk button[disabled]{opacity:.7;cursor:wait}
.chk .hint{font-size:13px;color:var(--muted);margin:8px 0 0}
.res{margin-top:14px;padding:14px 16px;border-radius:12px;border:1px solid var(--line);background:var(--bg)}
.res[hidden]{display:none}
.res strong{display:block;font-size:17px;margin-bottom:4px}
.res.ok{border-color:#16a34a}.res.ok strong{color:#15803d}
.res.wait{border-color:#d97706}.res.wait strong{color:#b45309}
.res.no{border-color:#64748b}
.res a.btn{display:inline-block;max-width:100%;white-space:normal;overflow-wrap:anywhere;margin-top:10px;font-weight:700}
html.dark .res.ok strong{color:#4ade80}html.dark .res.wait strong{color:#fbbf24}
`;

const SCRIPT = `(function(){
var api=(document.body.getAttribute('data-api')||'').replace(/\\/+$/,'');
var f=document.getElementById('chk-form'),i=document.getElementById('chk-phone'),b=document.getElementById('chk-go'),r=document.getElementById('chk-res');
if(!f)return;
var q=new URLSearchParams(location.search).get('n');
function show(cls,title,msg,buy){msg=String(msg||'').replace(/^(Approved|Not approved yet)\.\s*/,'');r.className='res '+cls;r.hidden=false;r.innerHTML='';var s=document.createElement('strong');s.textContent=title;r.appendChild(s);var p=document.createElement('span');p.textContent=msg;r.appendChild(p);if(buy){var a=document.createElement('a');a.className='btn';a.href='/data?number='+encodeURIComponent(i.value.replace(/\\s+/g,''));a.textContent='Buy MTN data for this number';r.appendChild(document.createElement('br'));r.appendChild(a);}r.focus();}
f.addEventListener('submit',function(e){e.preventDefault();var v=i.value.trim();if(!v){i.focus();return;}
b.disabled=true;b.textContent='Checking…';
fetch(api+'/public/data/check-mtn-number',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:v})}).then(function(res){return res.json().then(function(j){return{st:res.status,j:j}})}).then(function(x){
var j=x.j||{};
if(x.st===429){show('no','Too many checks','You can check 5 numbers every 10 minutes. Please try again shortly.');return;}
if(x.st!==200){show('no','Couldn\\'t check right now',(j.error&&j.error.message)||'Please try again in a few minutes.');return;}
if(j.status==='approved')show('ok','Approved',j.message,true);
else if(j.status==='not_approved')show('wait','Not approved yet',j.message,/hold the order|still buy/.test(j.message||''));
else if(j.status==='not_mtn')show('no','Not an MTN number',j.message,true);
else if(j.status==='invalid')show('no','Check the number',j.message);
else show('no','Couldn\\'t check right now',j.message||'Please try again in a few minutes.');
}).catch(function(){show('no','Couldn\\'t check right now','Check your connection and try again.');}).then(function(){b.disabled=false;b.textContent='Check number';});
});if(q){i.value=q;f.requestSubmit?f.requestSubmit():f.dispatchEvent(new Event('submit',{cancelable:true}));}})();`;

export function renderCheckNumberPage(opts: { apiUrl: string; siteUrl: string }): string {
  const main = `<article>
  <h1>Check my MTN number</h1>
  <p class="intro">MTN only delivers data bundles to numbers it has approved. New SIMs are sometimes not approved yet. Check a number here before you buy: it's free and nothing is charged.</p>
  <form class="chk" id="chk-form" novalidate>
    <label for="chk-phone">MTN number</label>
    <div class="row">
      <input id="chk-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 123 4567" maxlength="16" required aria-describedby="chk-hint" />
      <button id="chk-go" type="submit">Check number</button>
    </div>
    <p class="hint" id="chk-hint">Telecel and AirtelTigo numbers don't need approval.</p>
    <div id="chk-res" class="res" role="status" aria-live="polite" tabindex="-1" hidden></div>
    <noscript><p class="hint">This check needs JavaScript. You can still buy data: we check the number at checkout.</p></noscript>
  </form>

  <section id="why" aria-labelledby="why-h"><h2 class="sec" id="why-h">What the answers mean</h2>
  <ul>
    <li><strong>Approved:</strong> the number can receive MTN data bundles. Buy as normal.</li>
    <li><strong>Not approved yet:</strong> this is common with new SIMs. Only MTN decides when a number is approved. Try again later, or use another MTN number. When we can, we'll offer to hold your order and send it as soon as MTN approves the number, or refund you in full if it isn't approved in time.</li>
    <li><strong>Not an MTN number:</strong> Telecel and AirtelTigo numbers don't need approval.</li>
  </ul></section>
</article>`;
  return renderPublicPage({
    path: '/check-number',
    title: 'Check my MTN number',
    description: 'Check whether MTN has approved a number for data bundles before you buy. Free, no account needed.',
    siteUrl: opts.siteUrl,
    apiUrl: opts.apiUrl,
    bodyApi: opts.apiUrl,
    jsonLd: [{ '@context': 'https://schema.org', '@type': 'WebPage', name: 'Check my MTN number', url: `${opts.siteUrl}/check-number` }],
    main,
    extraCss: CSS,
    extraScript: SCRIPT,
  });
}

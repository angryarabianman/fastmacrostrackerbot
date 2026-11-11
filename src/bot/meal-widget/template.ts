import { texts } from "../i18n";
import type { Lang } from "../store";

/** Immutable document. All food data comes from the two versioned Telegram state strings. */
export function mealWidgetHtml(lang: Lang): string {
  const t = texts(lang), w = t.widget;
  const words = JSON.stringify({ kcal: t.kcal, total: t.total, macros: w.macroLabels, more: w.more,
    today: t.today, of: t.of, pending: w.pending, failed: w.failed, unavailable: t.editor.unavailable, per100: t.editor.modePer100 });
  return `<style>
body{margin:0;padding:12px 13px;padding-bottom:max(12px,env(safe-area-inset-bottom));color:var(--tg-theme-text-color);font:14px/1.4 system-ui;color-scheme:light dark}
*{box-sizing:border-box}#meal{--ink:var(--tg-theme-text-color);--hint:var(--tg-theme-hint-color);--link:var(--tg-theme-link-color);--line:var(--tg-theme-section-separator-color,rgba(128,128,128,.2));--soft:light-dark(rgba(18,111,167,.08),rgba(139,205,247,.12));--selected:light-dark(rgba(18,111,167,.055),rgba(139,205,247,.06));position:relative}
button{font:inherit;font-size:12px;line-height:1.4;min-height:34px;margin:0;border:1px solid transparent;border-radius:7px;padding:7px 10px;background:var(--soft);color:var(--link);cursor:pointer}button[disabled]{color:var(--hint);cursor:default}button:active{border-color:var(--link)}
.head,.total,.daily,.pages{display:flex;align-items:center;justify-content:space-between;gap:8px}.head{min-height:28px;margin-bottom:4px}.head strong{font-size:15px;font-weight:650}.head .hint{white-space:nowrap}
.food{padding:0;border-top:1px solid var(--line)}.food.selected{padding:0 8px 8px;margin:0 -8px;background:var(--selected);border-radius:8px}.row{display:grid;grid-template-columns:minmax(0,1fr) auto 10px;align-items:center;gap:2px 7px;width:100%;min-height:48px;text-align:left;padding:5px 0;background:transparent;color:var(--ink);border:0;border-radius:0;font-size:13px}.name{font-weight:500;overflow-wrap:anywhere}.amount{white-space:nowrap;font-size:12px}.nutrition,.hint,.pages,.daily{font-size:12px}.amount,.nutrition,.total-number,.daily{font-variant-numeric:tabular-nums}.nutrition{color:var(--hint);margin-top:2px;user-select:text}.row .nutrition{grid-column:1/-1;color:var(--ink);margin-top:0}.chevron{color:var(--link);text-align:right}.hint,.pages,.daily{color:var(--hint)}
.actions{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}.actions button{flex:1;min-width:0;border-color:var(--line)}.actions .smallmore{flex:0 0 34px;font-size:18px;padding:0 5px}.pages{margin:5px 0 7px}.pages button{min-height:30px;padding:3px 12px}.total{border-top:1px solid var(--line);padding-top:9px;gap:10px}.total-number{font-size:18px;font-weight:650}.daily{margin-top:8px}.meter{height:4px;background:var(--soft);margin:5px 0 0;border-radius:2px;overflow:hidden}.meter-fill{height:100%;background:var(--link)}.status{font-size:12px;color:var(--tg-theme-hint-color)}.status:not(:empty){margin-top:7px}[hidden]{display:none}
@media(max-width:350px){body{padding:11px;padding-bottom:max(11px,env(safe-area-inset-bottom))}.head strong{font-size:14px}.actions button{min-height:40px;padding:7px 5px}}
</style><div id="meal"></div><div id="status" class="status" role="status"></div>
<script>
(()=>{const W=${words},T=window.TelegramWidget,R=document.getElementById('meal'),S=document.getElementById('status');let d=null,m=null,busy=false,extra=false;
const esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const n=x=>Number(x).toLocaleString(${JSON.stringify(lang === "ru" ? "ru-RU" : "en-GB")},{maximumFractionDigits:1});
const macros=x=>W.macros.map((a,i)=>a+' '+n(x[i+1])).join(' · '),nutrition=x=>n(x[0])+' '+W.kcal+' · '+macros(x);
const btn=(x,cls='')=>'<button class="'+cls+'" data-c="'+esc(x[1])+'"'+(busy?' disabled':'')+'>'+esc(x[0])+'</button>';
function draw(){if(!d||!m){R.textContent=W.unavailable;return}if(m.k==='retired'){R.textContent=m.h;S.textContent='';return}const title=m.h.match(/^(.*) · (\\d\\d:\\d\\d)$/);let h='<div class="head"><div><strong>'+esc(title?title[1]:m.h)+'</strong>'+(title?'<span class="hint"> · '+esc(title[2])+'</span>':'')+'</div></div>';
h+=d.i.map(x=>{const selected=m.s===x[0],a=m.a||[],shown=m.k==='item'?a.slice(0,2):a;return '<div class="food'+(selected?' selected':'')+'"><button class="row" aria-expanded="'+selected+'" data-c="'+esc(selected?m.c+'card':m.c+'item:'+x[0])+'"'+(busy?' disabled':'')+'><span class="name">'+esc(x[1])+'</span><span class="amount">'+esc(x[2])+'</span><span class="chevron" aria-hidden="true">'+(selected?'⌃':'⌄')+'</span><span class="nutrition">'+esc(nutrition(x.slice(3)))+'</span></button>'+(selected?'<div class="actions">'+shown.map(x=>btn(x)).join('')+(m.k==='item'&&a.length>2?btn([W.more,'extra'],'smallmore'):'')+'</div>'+(m.k==='item'&&extra?'<div class="actions extras">'+a.slice(2).map(x=>btn(x)).join('')+'</div>':''):'')+'</div>'}).join('');
if(d.n>1)h+='<div class="pages">'+(d.p?btn(['←',m.c+'page:'+(d.p-1)]):'<button disabled>←</button>')+'<span>'+d.b+'–'+d.e+' / '+d.c+'</span>'+(d.p+1<d.n?btn(['→',m.c+'page:'+(d.p+1)]):'<button disabled>→</button>')+'</div>';
h+='<div class="total"><div><div class="total-number">'+esc(W.total+': '+n(d.t[0])+' '+W.kcal)+'</div><div class="nutrition">'+esc(macros(d.t))+'</div></div></div>'+(d.v?'<div class="hint">'+esc(W.per100)+'</div>':'');
if(d.d)h+='<div class="daily"><span>📊 '+esc(W.today)+'</span><span>'+esc(n(d.d[0])+' '+W.of+' '+n(d.d[1])+'–'+n(d.d[2])+' '+W.kcal)+'</span></div><div class="meter" aria-hidden="true"><div class="meter-fill" style="width:'+Math.max(0,Math.min(100,d.d[0]/d.d[2]*100))+'%"></div></div>';R.innerHTML=h;}
function read(){try{const a=JSON.parse(T.chatData||'null'),b=JSON.parse(T.publicData||'null');if(a&&b&&a.r===b.r&&(!d||a.r>=d.r)){d=a;m=b;draw()}}catch{S.textContent=W.failed}}
R.addEventListener('click',e=>{const b=e.target.closest('button[data-c]');if(!b||busy||m?.k==='retired')return;const c=b.dataset.c;if(c==='extra'){extra=!extra;draw();return}if(!T)return;busy=true;extra=false;S.textContent=W.pending;let req;try{req=T.request(c)}catch(e){req=Promise.reject(e)}draw();Promise.resolve(req).then(()=>{S.textContent=''},()=>{S.textContent=W.failed}).finally(()=>{busy=false;draw()})});
if(T){T.onEvent('chatDataChanged',read);T.onEvent('publicDataChanged',read);read();T.ready()}else R.textContent=W.unavailable;
})();
</script>`;
}

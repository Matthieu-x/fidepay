const $=id=>document.getElementById(id);let mode='register',me=null,config=null;
function money(c){return (Number(c||0)/100).toFixed(2)}
async function api(url,body){const r=await fetch(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const d=await r.json();if(!r.ok)throw Error(d.error||d.message||'Error');return d}
function modal(m){mode=m;$('modal').classList.remove('hidden');$('registerFields').classList.toggle('hidden',m==='login');$('loginFields').classList.toggle('hidden',m!=='login');$('modalTitle').textContent=m==='login'?'Iniciar sesión':'Crear cuenta FidePay';$('submitBtn').textContent=m==='login'?'Entrar':'Crear cuenta';$('switchMode').textContent=m==='login'?'Crear cuenta':'Iniciar sesión';$('formMsg').textContent='';$('form').reset();document.querySelectorAll('#registerFields input,#registerFields select').forEach(x=>x.disabled=m==='login');document.querySelectorAll('#loginFields input').forEach(x=>x.disabled=m!=='login')}
function showApp(){ $('modal').classList.add('hidden');$('app').classList.remove('hidden');['main','header','footer'].forEach(t=>{const el=document.querySelector(t);if(el)el.classList.add('hidden')});refresh()}
async function refresh(){try{const d=await api('/api/dashboard');me=d.user;$('userName').textContent=me.name;$('balance').textContent=money(me.balanceCents);$('earned').textContent=money(me.totalEarnedCents);$('ads').textContent=me.adsCompleted;$('heroBalance').textContent=money(me.balanceCents);$('heroAds').textContent=me.adsCompleted;$('activity').innerHTML=d.recent.length?d.recent.map(e=>`<div>${new Date(e.at).toLocaleString()} · ${e.status==='rewarded'?'Recompensa +$'+money(e.cents||1):(e.status==='admin-adjustment'?'Ajuste administrativo':e.status)}</div>`).join(''):'Aún no hay actividad.';if(me.role==='admin'){ $('adminPanel').classList.remove('hidden');const a=await api('/api/admin/overview');$('adminUsers').textContent=a.totalUsers;$('adminEvents').textContent=a.totalAds;$('adminTotal').textContent=money(a.totalRewardCents);$('usersTable').innerHTML=a.users.map(u=>`<tr><td>${escapeHtml(u.name)}<br>${escapeHtml(u.email)}</td><td>${escapeHtml(u.phoneCode)} ${escapeHtml(u.whatsapp)}</td><td>${escapeHtml(u.country)}</td><td>$${money(u.balanceCents)}</td><td>${u.adsCompleted}</td></tr>`).join('');$('adminEventList').innerHTML=a.events.map(e=>`<div>${escapeHtml(e.status)} · ${new Date(e.at).toLocaleString()}</div>`).join('')}}catch{}}
function escapeHtml(s){return String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
$('openLogin').onclick=()=>modal('login');$('openRegister').onclick=$('heroRegister').onclick=()=>modal('register');$('closeModal').onclick=()=>$('modal').classList.add('hidden');$('switchMode').onclick=()=>modal(mode==='login'?'register':'login');
$('form').onsubmit=async e=>{e.preventDefault();$('formMsg').textContent='Procesando…';const f=new FormData(e.target);try{if(mode==='login'){await api('/api/login',{email:f.get('loginEmail'),password:f.get('loginPassword')})}else{await api('/api/register',{name:f.get('name'),email:f.get('email'),password:f.get('password'),country:f.get('country'),phoneCode:f.get('phoneCode'),whatsapp:f.get('whatsapp'),terms:f.get('terms')==='on'})}showApp()}catch(err){$('formMsg').textContent=err.message}};
$('logout').onclick=async()=>{await api('/api/logout',{});location.reload()};$('withdraw').onclick=async()=>{const d=await api('/api/withdraw',{});alert(d.message)};
let adBusy=false,cool=null;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function cooldown(sec){clearInterval(cool);let left=sec;const tick=()=>{if(left<=0){clearInterval(cool);$('adTimer').textContent='Listo para el siguiente anuncio';$('adButton').disabled=false;return}$('adTimer').textContent='Siguiente anuncio en '+left+' s';left--};tick();cool=setInterval(tick,1000)}
function loadAdScript(){if(window.__adScript||!config||!config.adScriptUrl)return;window.__adScript=true;const s=document.createElement('script');s.src=config.adScriptUrl;s.async=true;if(config.adZone)s.dataset.zone=config.adZone;if(config.adSdkFn)s.dataset.sdk=config.adSdkFn;s.setAttribute('data-cfasync','false');document.head.appendChild(s)}
// Devuelve true SOLO si el SDK del proveedor mostró el anuncio y terminó sin error.
async function showAd(adId){const fn=config&&config.adSdkFn&&window[config.adSdkFn];if(typeof fn!=='function')return false;try{await fn({ymid:adId});return true}catch{return false}}
$('adButton').onclick=async()=>{
 if(adBusy)return;adBusy=true;$('adButton').disabled=true;let adId=null,rewardedOrDone=false;
 try{
  $('adTimer').textContent='Preparando anuncio…';
  const s=await api('/api/ad/start',{});adId=s.adId;const t0=Date.now();
  $('adText').textContent='Mira el anuncio hasta el final para recibir tu recompensa.';
  const shown=await showAd(adId);
  if(!shown){await api('/api/ad/complete',{adId,shown:false}).catch(()=>{});rewardedOrDone=true;$('adText').textContent='No se pudo mostrar el anuncio, así que no se acreditó nada. Inténtalo de nuevo.';$('adTimer').textContent='';$('adButton').disabled=false;return}
  const rest=s.minSeconds*1000-(Date.now()-t0);if(rest>0)await sleep(rest+200);
  const d=await api('/api/ad/complete',{adId,shown:true});rewardedOrDone=true;$('adText').textContent=d.message;await refresh();cooldown(config.intervalSeconds||10);
 }catch(e){$('adText').textContent=e.message;$('adTimer').textContent='';const w=/(\d+) s/.exec(e.message);if(w)cooldown(Number(w[1]));else $('adButton').disabled=false}
 finally{adBusy=false}
};
(async()=>{try{config=await api('/api/config');loadAdScript();const d=await api('/api/me');if(d.user)showApp()}catch{}})();
setInterval(()=>{if(me)refresh()},15000);
if('serviceWorker'in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));

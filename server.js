require('dotenv').config();
const express = require('express'), session = require('express-session'), helmet = require('helmet'), bcrypt = require('bcryptjs');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = express(), PORT = Number(process.env.PORT || 25376), HOST = process.env.HOST || '0.0.0.0';
const DB = path.join(__dirname, 'data', 'db.json');
fs.mkdirSync(path.dirname(DB), { recursive: true });
const secret = process.env.SESSION_SECRET || 'dev-only-change-this-secret';

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '30kb' }));
app.use(session({ secret, resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 86400000 } }));

// ---------- Config ----------
const rewardCents = () => Number(process.env.REWARD_PER_AD_CENTS || 1);
const intervalMs = () => Number(process.env.AD_INTERVAL_SECONDS || 10) * 1000;
const rewardsOn = () => process.env.REWARDS_ENABLED === 'true';

// ---------- Base de datos JSON (escritura atómica) ----------
function load() {
  try {
    const d = JSON.parse(fs.readFileSync(DB, 'utf8'));
    d.users = d.users || []; d.events = d.events || []; d.payouts = d.payouts || []; d.ads = d.ads || [];
    return d;
  } catch { return { users: [], events: [], payouts: [], ads: [] }; }
}
function save(d) {
  d.ads = d.ads.slice(-1000);
  const tmp = DB + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2), 'utf8');
  fs.renameSync(tmp, DB); // evita dejar el JSON a medias si el proceso se corta
}
const uuid = () => crypto.randomUUID();
function clean(s) { return String(s || '').trim(); }
function email(s) { return clean(s).toLowerCase(); }
function adminAccounts() { return [1, 2].map(i => ({ email: email(process.env['ADMIN_EMAIL_' + i]), password: process.env['ADMIN_PASSWORD_' + i] })).filter(a => a.email && a.password); }
function isAdminEmail(e) { return adminAccounts().some(a => a.email === e); }
function auth(req, res, next) { if (!req.session.user) return res.status(401).json({ error: 'Inicia sesión' }); next(); }
function admin(req, res, next) { if (!req.session.user || req.session.user.role !== 'admin') return res.status(403).json({ error: 'Acceso exclusivo de administración' }); next(); }
function publicUser(u) { return { id: u.id, name: u.name, email: u.email, phoneCode: u.phoneCode, whatsapp: u.whatsapp, country: u.country, createdAt: u.createdAt, role: u.role, balanceCents: u.balanceCents, totalEarnedCents: u.totalEarnedCents, adsCompleted: u.adsCompleted } }

app.get('/api/config', (req, res) => res.json({
  brand: 'FidePay',
  rewardCents: rewardCents(),
  intervalSeconds: intervalMs() / 1000,
  rewardsEnabled: rewardsOn(),
  adScriptUrl: process.env.AD_SCRIPT_URL || '',
  adZone: process.env.AD_ZONE || '',
  vignetteUrl: process.env.AD_VIGNETTE_URL || '',
  vignetteZone: process.env.AD_VIGNETTE_ZONE || '',
  directLink: process.env.AD_DIRECT_LINK || '',
  reloadSeconds: (() => { const r = Number(process.env.AD_RELOAD_SECONDS || 20); return r > 0 ? Math.max(10, r) : 0; })()
}));

// ---------- Cuentas ----------
app.post('/api/register', async (req, res) => {
  const name = clean(req.body.name), e = email(req.body.email), password = String(req.body.password || ''), country = clean(req.body.country), phoneCode = clean(req.body.phoneCode), whatsapp = clean(req.body.whatsapp);
  if (name.length < 2 || !e || !password || !country || !phoneCode || !whatsapp || !req.body.terms) return res.status(400).json({ error: 'Completa todos los campos y acepta los términos.' });
  if (!isAdminEmail(e) && !/^[a-z0-9._%+-]+@gmail\.com$/i.test(e)) return res.status(400).json({ error: 'Para registrarte necesitas una cuenta Gmail.' });
  if (password.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
  const d = load(); if (d.users.some(u => u.email === e)) return res.status(409).json({ error: 'Ese correo ya está registrado.' });
  const hash = await bcrypt.hash(password, 12), role = isAdminEmail(e) ? 'admin' : 'user';
  // Se vuelve a leer tras el await para no pisar escrituras de otras peticiones
  const d2 = load(); if (d2.users.some(u => u.email === e)) return res.status(409).json({ error: 'Ese correo ya está registrado.' });
  const u = { id: uuid(), name, email: e, passwordHash: hash, country, phoneCode, whatsapp, role, createdAt: new Date().toISOString(), balanceCents: 0, totalEarnedCents: 0, adsCompleted: 0, lastRewardAt: 0 };
  d2.users.push(u); save(d2); req.session.user = publicUser(u); res.json({ user: req.session.user });
});
app.post('/api/login', async (req, res) => {
  const e = email(req.body.email), password = String(req.body.password || ''), d = load(), u = d.users.find(x => x.email === e);
  if (u && await bcrypt.compare(password, u.passwordHash)) { req.session.user = publicUser(u); return res.json({ user: req.session.user }) }
  const a = adminAccounts().find(x => x.email === e);
  if (a && password === a.password) {
    const hash = await bcrypt.hash(password, 12);
    const d2 = load(); let user = d2.users.find(x => x.email === e);
    if (!user) { user = { id: uuid(), name: e.split('@')[0], email: e, passwordHash: hash, country: '—', phoneCode: '', whatsapp: '', role: 'admin', createdAt: new Date().toISOString(), balanceCents: 0, totalEarnedCents: 0, adsCompleted: 0, lastRewardAt: 0 }; d2.users.push(user); save(d2) }
    req.session.user = publicUser(user); return res.json({ user: req.session.user });
  }
  res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
});
app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/api/me', auth, (req, res) => { const u = load().users.find(x => x.id === req.session.user.id); if (!u) return res.status(401).json({ error: 'Sesión inválida' }); res.json({ user: publicUser(u) }) });
app.get('/api/dashboard', auth, (req, res) => {
  const d = load(), u = d.users.find(x => x.id === req.session.user.id);
  if (!u) return res.status(401).json({ error: 'Sesión inválida' });
  res.json({ user: publicUser(u), recent: d.events.filter(x => x.userId === u.id).slice(-12).reverse(), withdrawals: d.payouts.filter(x => x.userId === u.id) });
});

// ---------- Anuncios ----------
// Detección por presencia: la pestaña debe estar visible 10 s seguidos para sumar 1 recompensa.
const attention=new Map();
app.post('/api/ad/ping',auth,(req,res)=>{
 const d=load(),u=d.users.find(x=>x.id===req.session.user.id);
 if(!u)return res.status(401).json({error:'Sesión inválida'});
 if(!rewardsOn())return res.json({progress:0});
 const now=Date.now(),need=intervalMs();
 if(!req.body.visible){attention.delete(u.id);return res.json({progress:0})}
 let a=attention.get(u.id);
 if(!a||now-a.last>6000)a={since:now,last:now};
 a.last=now;attention.set(u.id,a);
 const el=now-a.since;let credited=false;
 if(el>=need&&now-(u.lastRewardAt||0)>=need){
  const c=rewardCents();u.balanceCents+=c;u.totalEarnedCents+=c;u.adsCompleted++;u.lastRewardAt=now;
  d.events.push({id:uuid(),userId:u.id,at:new Date(now).toISOString(),status:'rewarded',cents:c});
  save(d);credited=true;a.since=now;
 }
 res.json({progress:Math.min(el,need)/need,credited,balanceCents:u.balanceCents});
});
// Ruta antigua: acreditaba +1 centavo con solo hacer clic. Ya no existe.
app.post('/api/ad-slot', (req, res) => res.status(410).json({ error: 'Actualiza la página.' }));

app.post('/api/withdraw', auth, (req, res) => res.status(200).json({ ok: false, message: 'Los retiros estarán disponibles próximamente. FidePay todavía no procesa pagos.' }));
app.get('/api/admin/overview', auth, admin, (req, res) => { const d = load(), users = d.users.map(publicUser), sum = users.reduce((a, u) => a + u.balanceCents, 0); res.json({ users, totalUsers: users.length, totalAds: d.events.filter(e => e.status === 'rewarded').length, totalRewardCents: sum, payouts: d.payouts, events: d.events.slice(-100).reverse() }) });
app.post('/api/admin/user/:id/adjust', auth, admin, (req, res) => { const cents = Number(req.body.cents), reason = clean(req.body.reason); if (!Number.isInteger(cents) || !reason) return res.status(400).json({ error: 'Indica centavos enteros y motivo.' }); const d = load(), u = d.users.find(x => x.id === req.params.id); if (!u) return res.status(404).json({ error: 'Usuario no encontrado' }); u.balanceCents = Math.max(0, u.balanceCents + cents); d.events.push({ id: uuid(), userId: u.id, at: new Date().toISOString(), status: 'admin-adjustment', cents, reason }); save(d); res.json({ user: publicUser(u) }) });
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, HOST, () => console.log(`FidePay listo en http://${HOST}:${PORT}`));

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
const postbackRequired = () => process.env.POSTBACK_REQUIRED === 'true';
const AD_TTL = 2 * 60 * 1000; // un anuncio iniciado caduca a los 2 min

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
  adSdkFn: process.env.AD_SDK_FUNCTION || ''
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
// Flujo: start (crea un anuncio pendiente) -> el navegador lo muestra -> complete (informa que se vio)
// -> se acredita UNA sola vez. Si POSTBACK_REQUIRED=true además hace falta la confirmación del proveedor.
function tryCredit(d, u, ad, now) {
  if (ad.status !== 'pending' || !ad.clientDone) return false;
  if (postbackRequired() && !ad.verified) return false;
  ad.status = 'rewarded'; ad.rewardedAt = now;
  const cents = rewardCents();
  u.balanceCents += cents; u.totalEarnedCents += cents; u.adsCompleted++; u.lastRewardAt = now;
  d.events.push({ id: uuid(), userId: u.id, adId: ad.id, at: new Date(now).toISOString(), status: 'rewarded', cents });
  return true;
}

app.post('/api/ad/start', auth, (req, res) => {
  const d = load(), u = d.users.find(x => x.id === req.session.user.id);
  if (!u) return res.status(401).json({ error: 'Sesión inválida' });
  if (!rewardsOn()) return res.status(403).json({ error: 'Las recompensas están desactivadas.' });
  const now = Date.now(), wait = (u.lastRewardAt || 0) + intervalMs() - now;
  if (wait > 0) return res.status(429).json({ error: 'Espera ' + Math.ceil(wait / 1000) + ' s para el siguiente anuncio.', waitSeconds: Math.ceil(wait / 1000) });
  // Reutiliza el anuncio pendiente vigente (evita crear varios por doble toque); caduca los demás
  let ad = d.ads.find(a => a.userId === u.id && a.status === 'pending' && now - a.startedAt < AD_TTL);
  d.ads.filter(a => a.userId === u.id && a.status === 'pending' && now - a.startedAt >= AD_TTL).forEach(a => a.status = 'expired');
  if (!ad) { ad = { id: uuid(), userId: u.id, startedAt: now, status: 'pending', clientDone: false, verified: false }; d.ads.push(ad); }
  save(d);
  res.json({ adId: ad.id, minSeconds: intervalMs() / 1000 });
});

app.post('/api/ad/complete', auth, (req, res) => {
  const d = load(), u = d.users.find(x => x.id === req.session.user.id);
  if (!u) return res.status(401).json({ error: 'Sesión inválida' });
  const ad = d.ads.find(a => a.id === clean(req.body.adId) && a.userId === u.id);
  if (!ad) return res.status(404).json({ error: 'Anuncio no encontrado.' });
  if (ad.status !== 'pending') return res.status(409).json({ error: 'Este anuncio ya fue procesado.', status: ad.status });
  const now = Date.now();
  if (now - ad.startedAt > AD_TTL) { ad.status = 'expired'; save(d); return res.status(400).json({ error: 'El anuncio caducó. Inicia otro.' }) }
  if (!req.body.shown) { ad.status = 'not-shown'; save(d); return res.status(400).json({ error: 'El anuncio no se mostró. No se acredita nada.' }) }
  if (now - ad.startedAt < intervalMs()) return res.status(429).json({ error: 'El anuncio aún no terminó.' });
  ad.clientDone = true;
  const credited = tryCredit(d, u, ad, now);
  save(d);
  req.session.user = publicUser(u);
  res.json({ credited, pendingVerification: !credited, balanceCents: u.balanceCents, message: credited ? 'Recompensa acreditada.' : 'Anuncio visto. Esperando confirmación del proveedor.' });
});

// El proveedor llama aquí (S2S) cuando confirma la vista: /api/postback/ad?id=<adId>&secret=<POSTBACK_SECRET>
app.get('/api/postback/ad', (req, res) => {
  const expected = process.env.POSTBACK_SECRET || '';
  const got = String(req.query.secret || '');
  const ok = expected && got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  if (!ok) return res.status(403).send('forbidden');
  const d = load(), ad = d.ads.find(a => a.id === clean(req.query.id));
  if (!ad) return res.status(404).send('unknown');
  ad.verified = true;
  const u = d.users.find(x => x.id === ad.userId);
  if (u) tryCredit(d, u, ad, Date.now());
  save(d); res.send('ok');
});

// Ruta antigua: acreditaba +1 centavo con solo hacer clic. Ya no existe.
app.post('/api/ad-slot', (req, res) => res.status(410).json({ error: 'Actualiza la página.' }));

app.post('/api/withdraw', auth, (req, res) => res.status(200).json({ ok: false, message: 'Los retiros estarán disponibles próximamente. FidePay todavía no procesa pagos.' }));
app.get('/api/admin/overview', auth, admin, (req, res) => { const d = load(), users = d.users.map(publicUser), sum = users.reduce((a, u) => a + u.balanceCents, 0); res.json({ users, totalUsers: users.length, totalAds: d.events.filter(e => e.status === 'rewarded').length, totalRewardCents: sum, payouts: d.payouts, events: d.events.slice(-100).reverse() }) });
app.post('/api/admin/user/:id/adjust', auth, admin, (req, res) => { const cents = Number(req.body.cents), reason = clean(req.body.reason); if (!Number.isInteger(cents) || !reason) return res.status(400).json({ error: 'Indica centavos enteros y motivo.' }); const d = load(), u = d.users.find(x => x.id === req.params.id); if (!u) return res.status(404).json({ error: 'Usuario no encontrado' }); u.balanceCents = Math.max(0, u.balanceCents + cents); d.events.push({ id: uuid(), userId: u.id, at: new Date().toISOString(), status: 'admin-adjustment', cents, reason }); save(d); res.json({ user: publicUser(u) }) });
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, HOST, () => console.log(`FidePay listo en http://${HOST}:${PORT}`));

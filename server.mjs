import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = process.env.HOTSPOT_DATA || path.join(ROOT, 'data.json');
const PORT = Number(process.env.PORT || 4177);
const MASTER_EMAIL = 'rogerionegocios682@gmail.com';
const SECRET = process.env.HOTSPOT_SECRET || 'dev-secret-change-in-production';

const empty = () => ({ users: [], stores: [], contacts: [], campaigns: [], audit: [] });
function load() {
  try { return { ...empty(), ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) }; }
  catch { return empty(); }
}
let db = load();
// Produção: Postgres compartilhado (Neon/Supabase) em tabela própria, sem tocar outros sistemas.
// Aceita qualquer variável com endereço postgresql:// (padrão aprendido no PDV).
const DB_URL = Object.values(process.env).find(v => typeof v === 'string' && /^postgres(ql)?:\/\//.test(v.trim()));
const TABLE = process.env.VERCEL_ENV === 'preview' ? 'hotspot_state_preview_v2' : 'hotspot_state_v2';
let pool = null, pendingSave = null, dbReady = null;
async function ensureDb() {
  if (!DB_URL) return;
  if (!dbReady) dbReady = (async () => {
    const { default: pg } = await import('pg');
    pool = new pg.Pool({ connectionString: DB_URL.trim(), ssl: { rejectUnauthorized: false }, max: 1 });
    await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (id int PRIMARY KEY, data jsonb NOT NULL, revision int NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now())`);
  })();
  await dbReady;
  const r = await pool.query(`SELECT data FROM ${TABLE} WHERE id=1`);
  db = r.rows.length ? { ...empty(), ...r.rows[0].data } : empty();
}
function save() {
  if (DB_URL) {
    const snapshot = JSON.stringify(db);
    pendingSave = ensureDbReadyOnly().then(() => pool.query(
      `INSERT INTO ${TABLE} (id,data,revision,updated_at) VALUES (1,$1::jsonb,1,now())
       ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, revision=${TABLE}.revision+1, updated_at=now()`, [snapshot]));
    return;
  }
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}
async function ensureDbReadyOnly() { if (!pool) { const keep = db; await ensureDb(); db = keep; } }
const id = (p) => p + '_' + crypto.randomBytes(8).toString('hex');
const now = () => new Date().toISOString();
const hashPw = (pw) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
};
const checkPw = (pw, stored) => {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const calc = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
};
const sign = (payload) => {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return body + '.' + sig;
};
const verify = (token) => {
  try {
    const [body, sig] = String(token || '').split('.');
    const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (p.exp && p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
};
const session = (user) => sign({ sub: user.id, role: user.role, storeId: user.storeId || null, exp: Date.now() + 7 * 864e5 });
const onlyDigits = (s) => String(s || '').replace(/\D/g, '');
function validPhone(raw) {
  let d = onlyDigits(raw);
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  return /^[1-9]\d9\d{8}$/.test(d) ? '55' + d : null;
}
function validBirth(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T12:00:00Z');
  return !isNaN(d) && d < new Date() && d.getUTCFullYear() > 1900;
}
const isBirthday = (birth, date = new Date()) => {
  const [, m, d] = birth.split('-').map(Number);
  return m === date.getMonth() + 1 && d === date.getDate();
};
const publicStore = (s) => s && ({
  id: s.id, name: s.name, logoUrl: s.logoUrl || '', color: s.color || '#9a4a1f',
  welcome: s.welcome || 'Conecte-se ao nosso Wi-Fi', token: s.captiveToken,
  coupon: s.birthdayCoupon || '', active: s.status === 'ACTIVE',
});
const safeUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, storeId: u.storeId, status: u.status });
function audit(action, detail) { db.audit.push({ id: id('aud'), action, detail, at: now() }); }

function auth(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const p = verify(token);
  if (!p) return null;
  const user = db.users.find(u => u.id === p.sub && u.status === 'ACTIVE');
  return user ? { user, payload: p } : null;
}
function requireStore(req, res, storeId) {
  const a = auth(req);
  if (!a) { send(res, 401, { error: 'Sessão expirada. Entre novamente.' }); return null; }
  if (a.user.role !== 'MASTER' && a.user.storeId !== storeId) {
    send(res, 403, { error: 'Sem acesso a esta loja.' }); return null;
  }
  return a;
}
function send(res, status, obj, type = 'application/json; charset=utf-8') {
  const body = type.startsWith('application/json') ? JSON.stringify(obj) : obj;
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}
async function bodyJson(req) {
  const chunks = [];
  for await (const c of req) { chunks.push(c); if (Buffer.concat(chunks).length > 4_500_000) throw new Error('large'); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : {};
}
const renderMsg = (tpl, contact, store) => String(tpl || '')
  .replaceAll('{nome}', contact.name.split(' ')[0])
  .replaceAll('{loja}', store.name)
  .replaceAll('{cupom}', store.birthdayCoupon || '');

// Imagens de campanha: até 3, PNG/JPG/WebP, validadas por assinatura, máx. ~900KB cada após compressão no navegador.
function validateImages(input) {
  if (input == null) return [];
  if (!Array.isArray(input) || input.length > 3) return null;
  const out = [];
  for (const item of input) {
    const dataUrl = typeof item === 'string' ? item : item?.dataUrl;
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m || dataUrl.length > 1_250_000) return null;
    const buf = Buffer.from(m[2], 'base64');
    const sigOk = m[1] === 'png' ? buf.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      : m[1] === 'jpeg' ? (buf[0] === 0xff && buf[1] === 0xd8)
      : (buf.subarray(0,4).toString() === 'RIFF' && buf.subarray(8,12).toString() === 'WEBP');
    if (!sigOk || buf.length > 900_000) return null;
    out.push({ id: id('img'), mime: 'image/' + m[1], dataUrl, name: String(item?.name || 'banner').slice(0, 120) });
  }
  return out;
}
const campaignPublicImages = (c) => (c.images || []).map((im, i) => ({ id: im.id, name: im.name, url: `/api/campaign-image/${c.id}/${i}` }));
const welcomeCampaign = (storeId) => [...db.campaigns].reverse().find(x => x.storeId === storeId && x.welcome && x.type !== 'BIRTHDAY') || null;
const latestBanner = (storeId) => {
  const c = welcomeCampaign(storeId)?.images?.length ? welcomeCampaign(storeId)
    : [...db.campaigns].reverse().find(x => x.storeId === storeId && x.images?.length && x.type !== 'BIRTHDAY');
  return c ? { title: c.title, message: c.message || '', welcome: Boolean(c.welcome), images: campaignPublicImages(c) } : null;
};
const campaignView = (c) => ({ ...c, images: campaignPublicImages(c) });
const originOf = (req) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || (String(host).startsWith('localhost') ? 'http' : 'https');
  return proto + '://' + host;
};
// Destinatários sempre atualizados no disparo: entram todos os contatos da loja que
// aceitam promoções agora; quem descadastrou sai da fila (histórico já enviado fica).
function syncCampaignRecipients(req, store, campaign) {
  let consented = db.contacts.filter(c => c.storeId === store.id && c.consent);
  if (campaign.type === 'BIRTHDAY') consented = consented.filter(c => isBirthday(c.birthDate));
  const imgUrls = campaignPublicImages(campaign).map(im => originOf(req) + im.url);
  const previous = new Map(campaign.recipients.map(r => [r.contactId, r]));
  const current = consented.map(c => {
    const old = previous.get(c.id);
    const shareText = renderMsg(campaign.message || store.promoMessage, c, store);
    let text = shareText;
    if (imgUrls.length) text += '\n\n' + (imgUrls.length > 1 ? 'Veja as imagens da promoção:\n' + imgUrls.join('\n') : 'Veja a imagem da promoção: ' + imgUrls[0]);
    return { contactId: c.id, name: c.name, phone: c.phone, text, shareText, imageUrls: imgUrls,
      waLink: 'https://wa.me/' + c.phone + '?text=' + encodeURIComponent(text),
      sentAt: old?.sentAt || null, channel: old?.channel || null,
      autoStatus: old?.autoStatus || null, autoError: old?.autoError || null, queuedAt: old?.queuedAt || null };
  });
  const sentHistory = campaign.recipients.filter(r => r.sentAt && !consented.some(c => c.id === r.contactId));
  campaign.recipients = [...current, ...sentHistory];
  const pending = current.filter(r => !r.sentAt).length;
  campaign.status = pending === 0 && current.length ? 'SENT' : current.some(r => r.sentAt) ? 'PARTIAL' : 'READY';
  return { consented: consented.length, pending };
}
async function sendWhatsAppTemplate(req, store, campaign, recipient) {
  const cfg = store.whatsappApi;
  const components = [];
  const imageUrl = campaign.images?.length ? originOf(req) + campaignPublicImages(campaign)[0].url : null;
  // Template aprovado precisa ter cabeçalho de imagem para receber a foto de verdade.
  if (imageUrl && cfg.templateImage !== false)
    components.push({ type: 'header', parameters: [{ type: 'image', image: { link: imageUrl } }] });
  components.push({ type: 'body', parameters: [
    { type: 'text', text: recipient.name.split(' ')[0] },
    { type: 'text', text: store.name },
    { type: 'text', text: campaign.title || 'Promoção' },
  ] });
  const base = (process.env.WHATSAPP_GRAPH_BASE || 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
  const resp = await fetch(`${base}/${cfg.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: recipient.phone, type: 'template',
      template: { name: cfg.templateName, language: { code: cfg.language || 'pt_BR' }, components } }),
  });
  if (!resp.ok) {
    let detail = '';
    try { detail = (await resp.json())?.error?.message || ''; } catch {}
    throw new Error('HTTP ' + resp.status + (detail ? ': ' + detail.slice(0, 200) : ''));
  }
  return resp.json().catch(() => ({}));
}
async function dispatchCampaignApi(req, store, campaign) {
  const cfg = store.whatsappApi;
  let sent = 0; const errors = [];
  for (const r of campaign.recipients.filter(x => !x.sentAt)) {
    try {
      await sendWhatsAppTemplate(req, store, campaign, r);
      r.sentAt = now(); r.channel = 'whatsapp-api'; r.autoStatus = 'sent'; r.autoError = null; sent++;
    } catch (e) { r.autoStatus = 'error'; r.autoError = String(e.message || e); errors.push({ phone: r.phone, error: r.autoError }); }
  }
  campaign.status = campaign.recipients.filter(x => !x.sentAt).length === 0 && campaign.recipients.length ? 'SENT' : 'PARTIAL';
  return { sent, errors };
}
const whatsappApiConfigured = (store) => Boolean(store.whatsappApi?.phoneNumberId && store.whatsappApi?.token && store.whatsappApi?.templateName);
// --- Rede da loja: hotspot privado pelo Wi-Fi ---
// Sem vínculo confirmado, nada é bloqueado (ECOS BEACH não trava antes de vincular).
// Depois do vínculo, página do cliente e cadastro só funcionam do IP público da
// rede da loja (todos no mesmo Wi-Fi saem pelo mesmo IP). Painel/admin sempre acessível.
// IP: na Vercel usa cabeçalhos definidos pela plataforma (não o x-forwarded-for cru,
// que o cliente pode forjar); fora dela, endereço do socket.
const normalizeIp = (raw) => {
  let ip = String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
};
function clientIp(req) {
  if (process.env.HOTSPOT_ALLOW_TEST_IP === '1' && req.headers['x-test-client-ip'])
    return normalizeIp(req.headers['x-test-client-ip']);
  if (process.env.VERCEL) {
    const v = req.headers['x-vercel-forwarded-for'] || req.headers['x-real-ip'];
    if (v) return normalizeIp(String(v).split(',')[0]);
  }
  return normalizeIp(req.socket?.remoteAddress || '');
}
const validIp = (ip) => {
  ip = normalizeIp(ip);
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return ip.split('.').every(n => Number(n) <= 255);
  return /^[0-9a-f:]+$/.test(ip) && ip.includes(':') && ip.length <= 45;
};
const ipv4Num = (ip) => ip.split('.').reduce((a, n) => a * 256 + Number(n), 0);
function ipMatches(ip, entry) {
  ip = normalizeIp(ip); entry = String(entry || '').trim().toLowerCase();
  if (!entry) return false;
  if (entry.includes('/')) {
    const [base, bitsRaw] = entry.split('/');
    const bits = Number(bitsRaw);
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || !/^(\d{1,3}\.){3}\d{1,3}$/.test(base) || !(bits >= 0 && bits <= 32)) return false;
    if (bits === 0) return true;
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    return (ipv4Num(ip) & mask) === (ipv4Num(base) & mask);
  }
  return ip === normalizeIp(entry);
}
const validCidrOrIp = (v) => {
  v = String(v || '').trim();
  if (v.includes('/')) { const [b, bits] = v.split('/'); return validIp(b) && /^(\d{1,3}\.){3}\d{1,3}$/.test(normalizeIp(b)) && Number(bits) >= 0 && Number(bits) <= 32; }
  return validIp(v);
};
const networkOf = (store) => store.network || { enabled: false, ips: [], localRanges: [], gateway: '', expiryDays: 180 };
function networkAllowed(req, store) {
  const net = networkOf(store);
  if (!net.enabled || !net.ips?.length) return { allowed: true, locked: false, ip: clientIp(req) };
  const ip = clientIp(req);
  const t = Date.now();
  const hit = net.ips.find(e => ipMatches(ip, e.ip) && (!e.expiresAt || new Date(e.expiresAt).getTime() > t));
  const expiredHit = !hit && net.ips.some(e => ipMatches(ip, e.ip));
  // Faixa local/gateway: vale quando o sistema roda dentro da rede (IP privado do cliente).
  const localHit = (net.localRanges || []).some(r => ipMatches(ip, r));
  return { allowed: Boolean(hit || localHit), locked: true, ip, expired: expiredHit && !localHit };
}
const networkView = (req, store) => {
  const net = networkOf(store);
  const check = networkAllowed(req, store);
  return { enabled: Boolean(net.enabled && net.ips?.length), ips: net.ips || [], localRanges: net.localRanges || [],
    gateway: net.gateway || '', expiryDays: net.expiryDays || 180, currentIp: check.ip,
    currentAllowed: check.allowed, updatedAt: net.updatedAt || null };
};
const NETWORK_BLOCKED_MSG = 'Conecte no Wi-Fi da loja para usar o hotspot. Este cadastro só funciona na rede da loja.';
function captiveNetworkGuard(req, res, store) {
  const check = networkAllowed(req, store);
  if (check.allowed) return true;
  send(res, 403, { error: check.expired
    ? 'O vínculo da rede da loja venceu. Peça para a loja renovar em Configurações → Rede da loja, estando no Wi-Fi da loja.'
    : NETWORK_BLOCKED_MSG,
    networkBlocked: true, storeName: store.name });
  return false;
}

// Promoção de boas-vindas: ao cadastrar/conectar, entra na campanha ativa.
// Com API oficial configurada, dispara template com imagem+texto na hora; sem API,
// fica em fila assistida no painel (nunca promete automático sem a Meta ligada).
async function triggerWelcome(req, store, contact) {
  const campaign = welcomeCampaign(store.id);
  if (!campaign || !contact.consent) return null;
  campaign.deliveries = campaign.deliveries || [];
  syncCampaignRecipients(req, store, campaign);
  let recipient = campaign.recipients.find(r => r.contactId === contact.id);
  if (!recipient) return null;
  // Cada conexão gera uma entrega; reabre a fila assistida se já tinha sido enviada antes.
  recipient.sentAt = null; recipient.channel = null; recipient.queuedAt = now();
  const delivery = { id: id('ent'), contactId: contact.id, name: contact.name, phone: contact.phone, at: now(), status: 'queued', channel: 'assisted-queue', error: null };
  if (whatsappApiConfigured(store)) {
    try {
      await sendWhatsAppTemplate(req, store, campaign, recipient);
      recipient.sentAt = now(); recipient.channel = 'whatsapp-api-auto'; recipient.autoStatus = 'sent'; recipient.autoError = null;
      delivery.status = 'sent'; delivery.channel = 'whatsapp-api-auto';
    } catch (e) {
      recipient.autoStatus = 'error'; recipient.autoError = String(e.message || e);
      delivery.status = 'error'; delivery.channel = 'whatsapp-api-auto'; delivery.error = recipient.autoError;
    }
  } else {
    recipient.autoStatus = 'queued-no-api'; recipient.autoError = null;
  }
  campaign.deliveries.push(delivery);
  campaign.deliveries = campaign.deliveries.slice(-200);
  campaign.status = campaign.recipients.filter(r => !r.sentAt).length ? (campaign.recipients.some(r => r.sentAt) ? 'PARTIAL' : 'READY') : 'SENT';
  audit('welcome.' + delivery.status, store.name + ' -> ' + contact.phone);
  return { campaignId: campaign.id, campaignTitle: campaign.title, status: delivery.status, channel: delivery.channel, error: delivery.error,
    images: campaignPublicImages(campaign), message: recipient.shareText || recipient.text };
}

const routes = [];
const route = (method, pattern, fn) => routes.push({ method, pattern, fn });

route('GET', /^\/api\/health$/, (req, res) => send(res, 200, {
  ok: true, app: 'Hotspot Wi-Fi — Herculano Gestor',
  backend: DB_URL ? 'postgres' : 'arquivo', tabela: DB_URL ? TABLE : null,
  masterConfigured: db.users.some(u => u.role === 'MASTER'),
  stores: db.stores.length, contacts: db.contacts.length,
}));

// --- Master / lojas ---
route('POST', /^\/api\/master\/setup$/, async (req, res) => {
  if (db.users.some(u => u.role === 'MASTER')) return send(res, 409, { error: 'Master já configurado.' });
  const b = await bodyJson(req);
  if (!b.password || b.password.length < 8) return send(res, 400, { error: 'Senha master precisa de 8+ caracteres.' });
  const user = { id: id('usr'), name: 'Rogerio Herculano', email: MASTER_EMAIL, role: 'MASTER', storeId: null, status: 'ACTIVE', passwordHash: hashPw(b.password), createdAt: now() };
  db.users.push(user); audit('master.setup', user.email); save();
  send(res, 201, { token: session(user), user: safeUser(user) });
});
route('POST', /^\/api\/login$/, async (req, res) => {
  const b = await bodyJson(req);
  const user = db.users.find(u => u.email === String(b.email || '').toLowerCase().trim());
  if (!user || !checkPw(b.password || '', user.passwordHash)) return send(res, 401, { error: 'E-mail ou senha incorretos.' });
  if (user.status !== 'ACTIVE') return send(res, 403, { error: 'Cadastro aguardando ativação pelo administrador.' });
  send(res, 200, { token: session(user), user: safeUser(user) });
});
route('POST', /^\/api\/stores\/register$/, async (req, res) => {
  const b = await bodyJson(req);
  const email = String(b.email || '').toLowerCase().trim();
  if (!b.storeName || !b.ownerName || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !b.password || b.password.length < 8)
    return send(res, 400, { error: 'Preencha loja, responsável, e-mail válido e senha de 8+ caracteres.' });
  if (db.users.some(u => u.email === email)) return send(res, 409, { error: 'E-mail já cadastrado.' });
  const store = {
    id: id('loja'), name: b.storeName, ownerName: b.ownerName, phone: validPhone(b.phone) || '',
    status: 'PENDING', captiveToken: crypto.randomBytes(18).toString('hex'),
    logoUrl: '', color: '#9a4a1f', welcome: 'Conecte-se ao nosso Wi-Fi e receba novidades',
    birthdayCoupon: 'ANIVERSARIO10',
    birthdayMessage: 'Feliz aniversário, {nome}! 🎉 A {loja} preparou um presente para você: use o cupom {cupom} hoje. Te esperamos!',
    promoMessage: 'Olá, {nome}! A {loja} tem uma novidade para você. Passe aqui e aproveite!',
    whatsappApi: { phoneNumberId: '', token: '', templateName: '', language: 'pt_BR' },
    network: { enabled: false, ips: [], localRanges: [], gateway: '', expiryDays: 180 },
    createdAt: now(),
  };
  const user = { id: id('usr'), name: b.ownerName, email, role: 'STORE_ADMIN', storeId: store.id, status: 'PENDING', passwordHash: hashPw(b.password), createdAt: now() };
  db.stores.push(store); db.users.push(user); audit('store.register', store.name); save();
  send(res, 201, { message: 'Cadastro recebido. Aguarde a ativação do administrador.', store: publicStore(store) });
});
route('GET', /^\/api\/master\/stores$/, (req, res) => {
  const a = auth(req);
  if (!a || a.user.role !== 'MASTER') return send(res, 403, { error: 'Só o master.' });
  send(res, 200, { stores: db.stores.map(s => ({ ...publicStore(s), status: s.status, ownerName: s.ownerName, contacts: db.contacts.filter(c => c.storeId === s.id).length })) });
});
route('POST', /^\/api\/master\/stores\/([^/]+)\/(activate|deactivate)$/, (req, res, m) => {
  const a = auth(req);
  if (!a || a.user.role !== 'MASTER') return send(res, 403, { error: 'Só o master.' });
  const store = db.stores.find(s => s.id === m[1]);
  if (!store) return send(res, 404, { error: 'Loja não encontrada.' });
  store.status = m[2] === 'activate' ? 'ACTIVE' : 'INACTIVE';
  db.users.filter(u => u.storeId === store.id).forEach(u => u.status = store.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE');
  audit('store.' + m[2], store.name); save();
  send(res, 200, { store: publicStore(store) });
});

// --- Página cativa pública ---
route('GET', /^\/api\/captive\/([^/]+)$/, (req, res, m) => {
  const store = db.stores.find(s => s.captiveToken === m[1]);
  if (!store || store.status !== 'ACTIVE') return send(res, 404, { error: 'Hotspot não encontrado ou desativado.' });
  if (!captiveNetworkGuard(req, res, store)) return;
  send(res, 200, { store: publicStore(store), banner: latestBanner(store.id), networkLocked: networkAllowed(req, store).locked });
});
route('POST', /^\/api\/captive\/([^/]+)\/register$/, async (req, res, m) => {
  const store = db.stores.find(s => s.captiveToken === m[1]);
  if (!store || store.status !== 'ACTIVE') return send(res, 404, { error: 'Hotspot não encontrado ou desativado.' });
  if (!captiveNetworkGuard(req, res, store)) return;
  const b = await bodyJson(req);
  const phone = validPhone(b.whatsapp);
  if (!b.name || String(b.name).trim().length < 2) return send(res, 400, { error: 'Informe seu nome.' });
  if (!phone) return send(res, 400, { error: 'WhatsApp inválido. Use DDD + número.' });
  if (!validBirth(b.birthDate)) return send(res, 400, { error: 'Data de nascimento inválida.' });
  if (b.consent !== true) return send(res, 400, { error: 'É preciso aceitar receber promoções para conectar.' });
  let contact = db.contacts.find(c => c.storeId === store.id && c.phone === phone);
  if (contact) {
    contact.name = String(b.name).trim(); contact.birthDate = b.birthDate;
    contact.consent = true; contact.consentAt = now(); contact.optOutAt = null; contact.lastSeenAt = now(); contact.visits = (contact.visits || 1) + 1;
  } else {
    contact = { id: id('cto'), storeId: store.id, name: String(b.name).trim(), phone, birthDate: b.birthDate, consent: true, consentAt: now(), optOutAt: null, visits: 1, createdAt: now(), lastSeenAt: now() };
    db.contacts.push(contact);
  }
  const welcome = await triggerWelcome(req, store, contact);
  save();
  const optOutToken = sign({ contactId: contact.id, purpose: 'optout' });
  send(res, 201, {
    message: 'Cadastro feito! Internet liberada. 🎉',
    birthdayToday: isBirthday(contact.birthDate),
    coupon: isBirthday(contact.birthDate) ? store.birthdayCoupon : null,
    welcome,
    optOutUrl: '/descadastrar/' + optOutToken,
  });
});
route('POST', /^\/api\/optout\/([^/]+)$/, (req, res, m) => {
  const p = verify(m[1]);
  const contact = p && db.contacts.find(c => c.id === p.contactId);
  if (!contact) return send(res, 404, { error: 'Link inválido.' });
  contact.consent = false; contact.optOutAt = now(); save();
  send(res, 200, { message: 'Descadastro feito. Você não receberá mais promoções.' });
});

route('GET', /^\/api\/campaign-image\/([^/]+)\/(\d+)$/, (req, res, m) => {
  const campaign = db.campaigns.find(c => c.id === m[1]);
  const image = campaign?.images?.[Number(m[2])];
  if (!image) return send(res, 404, { error: 'Imagem não encontrada.' });
  const buf = Buffer.from(image.dataUrl.split(',')[1], 'base64');
  res.writeHead(200, { 'Content-Type': image.mime, 'Cache-Control': 'public, max-age=86400', 'Content-Length': buf.length });
  res.end(buf);
});

// QR Code da página da loja (SVG autenticado, para cartaz mesa/balcão)
route('GET', /^\/api\/stores\/([^/]+)\/qr\.svg$/, async (req, res, m, url) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  if (!store) return send(res, 404, { error: 'Loja não encontrada.' });
  const origin = url.searchParams.get('origin') || ('https://' + (req.headers.host || 'localhost'));
  const { default: QRCode } = await import('qrcode');
  const svg = await QRCode.toString(origin + '/c/' + store.captiveToken, { type: 'svg', margin: 1, width: 640 });
  send(res, 200, svg, 'image/svg+xml');
});

// --- Painel da loja ---
route('GET', /^\/api\/stores\/([^/]+)\/dashboard$/, (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  if (!store) return send(res, 404, { error: 'Loja não encontrada.' });
  const contacts = db.contacts.filter(c => c.storeId === store.id);
  const today = contacts.filter(c => c.consent && isBirthday(c.birthDate));
  const month = contacts.filter(c => c.consent && Number(c.birthDate.split('-')[1]) === new Date().getMonth() + 1);
  send(res, 200, {
    store: { ...publicStore(store), status: store.status, birthdayMessage: store.birthdayMessage, promoMessage: store.promoMessage,
      whatsappApi: { phoneNumberId: store.whatsappApi.phoneNumberId, templateName: store.whatsappApi.templateName, language: store.whatsappApi.language, templateImage: store.whatsappApi.templateImage !== false, tokenConfigured: Boolean(store.whatsappApi.token), configured: whatsappApiConfigured(store) },
      network: networkView(req, store),
      welcomeCampaign: (() => { const w = welcomeCampaign(store.id); return w ? { id: w.id, title: w.title, images: campaignPublicImages(w), queued: w.recipients.filter(r => !r.sentAt).length } : null; })() },
    stats: { contacts: contacts.length, optedIn: contacts.filter(c => c.consent).length, birthdayToday: today.length, birthdayMonth: month.length, campaigns: db.campaigns.filter(c => c.storeId === store.id).length, welcomeQueued: (welcomeCampaign(store.id)?.recipients.filter(r => !r.sentAt).length || 0) },
    birthdayToday: today,
  });
});
route('GET', /^\/api\/stores\/([^/]+)\/contacts$/, (req, res, m, url) => {
  if (!requireStore(req, res, m[1])) return;
  let contacts = db.contacts.filter(c => c.storeId === m[1]);
  const q = (url.searchParams.get('q') || '').toLowerCase();
  const filter = url.searchParams.get('filter');
  if (q) contacts = contacts.filter(c => c.name.toLowerCase().includes(q) || c.phone.includes(onlyDigits(q)));
  if (filter === 'birthday-today') contacts = contacts.filter(c => isBirthday(c.birthDate));
  if (filter === 'birthday-month') contacts = contacts.filter(c => Number(c.birthDate.split('-')[1]) === new Date().getMonth() + 1);
  if (filter === 'opted-in') contacts = contacts.filter(c => c.consent);
  send(res, 200, { contacts: contacts.sort((a, b) => a.name.localeCompare(b.name)) });
});
route('GET', /^\/api\/stores\/([^/]+)\/contacts\.csv$/, (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const rows = [['nome', 'whatsapp', 'nascimento', 'consentimento', 'cadastro']];
  db.contacts.filter(c => c.storeId === m[1]).forEach(c => rows.push([c.name, c.phone, c.birthDate, c.consent ? 'sim' : 'nao', c.createdAt]));
  const csv = rows.map(r => r.map(v => '"' + String(v).replaceAll('"', '""') + '"').join(';')).join('\n');
  send(res, 200, '\ufeff' + csv, 'text/csv; charset=utf-8');
});
route('PUT', /^\/api\/stores\/([^/]+)\/settings$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  const b = await bodyJson(req);
  for (const k of ['name', 'logoUrl', 'color', 'welcome', 'birthdayCoupon', 'birthdayMessage', 'promoMessage'])
    if (typeof b[k] === 'string') store[k] = b[k].slice(0, 1000);
  if (b.whatsappApi) {
    for (const k of ['phoneNumberId', 'templateName', 'language'])
      if (typeof b.whatsappApi[k] === 'string') store.whatsappApi[k] = b.whatsappApi[k].slice(0, 200);
    if (typeof b.whatsappApi.token === 'string' && b.whatsappApi.token) store.whatsappApi.token = b.whatsappApi.token;
    if (typeof b.whatsappApi.templateImage === 'boolean') store.whatsappApi.templateImage = b.whatsappApi.templateImage;
  }
  if (b.regenerateToken) store.captiveToken = crypto.randomBytes(18).toString('hex');
  save();
  send(res, 200, { store: publicStore(store) });
});
// Rede da loja: vincular o Wi-Fi atual (só dono/master logado, com confirmação).
// A trava só liga depois do vínculo; painel continua acessível de qualquer rede
// para poder renovar se o IP da loja mudar.
route('GET', /^\/api\/stores\/([^/]+)\/network$/, (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  if (!store) return send(res, 404, { error: 'Loja não encontrada.' });
  send(res, 200, { network: networkView(req, store) });
});
route('POST', /^\/api\/stores\/([^/]+)\/network\/bind$/, async (req, res, m) => {
  const a = requireStore(req, res, m[1]); if (!a) return;
  const store = db.stores.find(s => s.id === m[1]);
  if (!store) return send(res, 404, { error: 'Loja não encontrada.' });
  const b = await bodyJson(req);
  if (b.confirm !== true) return send(res, 400, { error: 'Confirme que você está conectado no Wi-Fi da loja.' });
  const ip = clientIp(req);
  if (!validIp(ip)) return send(res, 400, { error: 'Não foi possível identificar o IP desta rede.' });
  store.network = networkOf(store);
  const expiryDays = Math.min(365, Math.max(7, Number(b.expiryDays) || store.network.expiryDays || 180));
  store.network.expiryDays = expiryDays;
  const entry = { ip, label: String(b.label || 'Wi-Fi da loja').slice(0, 80), addedAt: now(),
    addedBy: a.user.email, expiresAt: new Date(Date.now() + expiryDays * 864e5).toISOString() };
  store.network.ips = [...(store.network.ips || []).filter(e => normalizeIp(e.ip) !== ip), entry].slice(-10);
  store.network.enabled = true;
  store.network.updatedAt = now();
  audit('network.bind', store.name + ' ' + ip); save();
  send(res, 200, { network: networkView(req, store), message: 'Rede vinculada. A partir de agora o cadastro do cliente só funciona neste Wi-Fi.' });
});
route('POST', /^\/api\/stores\/([^/]+)\/network\/unbind$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  if (!store) return send(res, 404, { error: 'Loja não encontrada.' });
  const b = await bodyJson(req);
  store.network = networkOf(store);
  if (b.ip) store.network.ips = (store.network.ips || []).filter(e => normalizeIp(e.ip) !== normalizeIp(b.ip));
  else store.network.ips = [];
  if (!store.network.ips.length) store.network.enabled = false;
  store.network.updatedAt = now();
  audit('network.unbind', store.name + ' ' + (b.ip || 'todas')); save();
  send(res, 200, { network: networkView(req, store) });
});
route('PUT', /^\/api\/stores\/([^/]+)\/network$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  if (!store) return send(res, 404, { error: 'Loja não encontrada.' });
  const b = await bodyJson(req);
  store.network = networkOf(store);
  if (Array.isArray(b.localRanges)) {
    const ranges = b.localRanges.map(x => String(x).trim()).filter(Boolean).slice(0, 10);
    if (!ranges.every(validCidrOrIp)) return send(res, 400, { error: 'Faixa local inválida. Use IP ou CIDR, ex.: 192.168.1.0/24.' });
    store.network.localRanges = ranges;
  }
  if (typeof b.gateway === 'string') {
    if (b.gateway && !validIp(b.gateway)) return send(res, 400, { error: 'Gateway inválido.' });
    store.network.gateway = b.gateway.trim();
  }
  if (Array.isArray(b.addIps)) {
    const ips = b.addIps.map(x => String(x).trim()).filter(Boolean).slice(0, 10);
    if (!ips.every(validCidrOrIp)) return send(res, 400, { error: 'IP/faixa inválida. Use IP ou CIDR, ex.: 177.10.20.30 ou 177.10.20.0/24.' });
    const expiryDays = store.network.expiryDays || 180;
    for (const ip of ips) {
      store.network.ips = [...(store.network.ips || []).filter(e => e.ip !== ip),
        { ip, label: 'IP cadastrado manualmente', addedAt: now(), expiresAt: new Date(Date.now() + expiryDays * 864e5).toISOString() }].slice(-10);
    }
    if (ips.length) store.network.enabled = true;
  }
  if (typeof b.enabled === 'boolean') {
    if (b.enabled && !store.network.ips?.length) return send(res, 400, { error: 'Vincule a rede da loja antes de ligar a trava.' });
    store.network.enabled = b.enabled;
  }
  store.network.updatedAt = now();
  audit('network.settings', store.name); save();
  send(res, 200, { network: networkView(req, store) });
});
route('POST', /^\/api\/stores\/([^/]+)\/campaigns$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  const b = await bodyJson(req);
  const type = ['PROMO', 'BIRTHDAY', 'INFO'].includes(b.type) ? b.type : 'PROMO';
  let recipients = db.contacts.filter(c => c.storeId === store.id && c.consent);
  if (type === 'BIRTHDAY') recipients = recipients.filter(c => isBirthday(c.birthDate));
  if (Array.isArray(b.contactIds) && b.contactIds.length) recipients = recipients.filter(c => b.contactIds.includes(c.id));
  const images = validateImages(b.images);
  if (!images) return send(res, 400, { error: 'Imagem inválida. Envie até 3 imagens PNG, JPG ou WebP de até 900KB cada após compressão.' });
  const template = b.message || (type === 'BIRTHDAY' ? store.birthdayMessage : store.promoMessage);
  const campaign = {
    id: id('cmp'), storeId: store.id, type, title: b.title || (type === 'BIRTHDAY' ? 'Aniversariantes do dia' : 'Promoção'),
    message: template, images, createdAt: now(), status: 'READY', deliveries: [],
    welcome: Boolean(b.welcome) && type !== 'BIRTHDAY',
    recipients: recipients.map(c => {
      const baseText = renderMsg(template, c, store);
      return { contactId: c.id, name: c.name, phone: c.phone, text: baseText, shareText: baseText, imageUrls: [], waLink: '', sentAt: null, channel: null, autoStatus: null, autoError: null, queuedAt: null };
    }),
  };
  if (campaign.welcome) db.campaigns.filter(c => c.storeId === store.id).forEach(c => c.welcome = false);
  const imgUrls = campaignPublicImages(campaign).map(im => originOf(req) + im.url);
  campaign.recipients.forEach(r => {
    r.imageUrls = imgUrls;
    if (imgUrls.length) r.text += '\n\n' + (imgUrls.length > 1 ? 'Veja as imagens da promoção:\n' + imgUrls.join('\n') : 'Veja a imagem da promoção: ' + imgUrls[0]);
    r.waLink = 'https://wa.me/' + r.phone + '?text=' + encodeURIComponent(r.text);
  });
  db.campaigns.push(campaign); audit('campaign.create', campaign.title); save();
  send(res, 201, { campaign: campaignView(campaign) });
});
route('GET', /^\/api\/stores\/([^/]+)\/campaigns$/, (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  send(res, 200, { campaigns: db.campaigns.filter(c => c.storeId === m[1]).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(campaignView) });
});
route('POST', /^\/api\/stores\/([^/]+)\/campaigns\/([^/]+)\/welcome$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const campaign = db.campaigns.find(c => c.id === m[2] && c.storeId === m[1]);
  if (!campaign) return send(res, 404, { error: 'Campanha não encontrada nesta loja.' });
  if (campaign.type === 'BIRTHDAY') return send(res, 400, { error: 'Campanha de aniversário não pode ser a promoção de boas-vindas.' });
  const b = await bodyJson(req);
  const active = b.active !== false;
  if (active) db.campaigns.filter(c => c.storeId === m[1]).forEach(c => c.welcome = false);
  campaign.welcome = active;
  audit('campaign.welcome.' + (active ? 'on' : 'off'), campaign.title); save();
  send(res, 200, { campaign: campaignView(campaign) });
});
route('POST', /^\/api\/stores\/([^/]+)\/campaigns\/([^/]+)\/mark-sent$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const campaign = db.campaigns.find(c => c.id === m[2] && c.storeId === m[1]);
  if (!campaign) return send(res, 404, { error: 'Campanha não encontrada.' });
  const b = await bodyJson(req);
  const store = db.stores.find(s => s.id === m[1]);
  syncCampaignRecipients(req, store, campaign);
  campaign.recipients.forEach(r => { if (!b.contactId || r.contactId === b.contactId) { if (!r.sentAt) { r.sentAt = now(); r.channel = b.channel === 'share-image' ? 'share-image' : 'wa.me'; r.autoStatus = 'sent'; } } });
  campaign.status = campaign.recipients.filter(r => !r.sentAt).length === 0 && campaign.recipients.length ? 'SENT' : 'PARTIAL';
  save();
  send(res, 200, { campaign: campaignView(campaign) });
});
// Disparar campanha cadastrada para todos os contatos que aceitam promoções.
// Com API oficial configurada: disparo automático por template. Sem API: devolve a
// fila assistida (wa.me contato a contato), sem prometer envio em massa automático.
route('POST', /^\/api\/stores\/([^/]+)\/campaigns\/([^/]+)\/dispatch-all$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  const campaign = db.campaigns.find(c => c.id === m[2] && c.storeId === m[1]);
  if (!campaign) return send(res, 404, { error: 'Campanha não encontrada nesta loja.' });
  if (campaign.type === 'BIRTHDAY') return send(res, 400, { error: 'Campanha de aniversário vai só para aniversariantes. Escolha uma campanha de promoção para disparar para todos.' });
  const { consented, pending } = syncCampaignRecipients(req, store, campaign);
  if (!consented) { save(); return send(res, 400, { error: 'Nenhum contato aceita promoções no momento.' }); }
  if (whatsappApiConfigured(store)) {
    const { sent, errors } = await dispatchCampaignApi(req, store, campaign);
    audit('campaign.dispatch-all.api', campaign.title + ' sent=' + sent);
    save();
    return send(res, 200, { mode: 'api', consented, pending: campaign.recipients.filter(r => !r.sentAt).length, sent, errors, campaign: campaignView(campaign) });
  }
  audit('campaign.dispatch-all.assisted', campaign.title + ' pending=' + pending);
  save();
  send(res, 200, { mode: 'assisted', consented, pending, sent: 0, errors: [], campaign: campaignView(campaign) });
});
// Envio pela API oficial (só se a loja configurou token/número/template próprios)
route('POST', /^\/api\/stores\/([^/]+)\/campaigns\/([^/]+)\/send-api$/, async (req, res, m) => {
  if (!requireStore(req, res, m[1])) return;
  const store = db.stores.find(s => s.id === m[1]);
  const campaign = db.campaigns.find(c => c.id === m[2] && c.storeId === m[1]);
  if (!campaign) return send(res, 404, { error: 'Campanha não encontrada.' });
  if (!whatsappApiConfigured(store))
    return send(res, 400, { error: 'API oficial do WhatsApp não configurada. Configure número, token e template aprovados, ou use o envio assistido.' });
  syncCampaignRecipients(req, store, campaign);
  const { sent, errors } = await dispatchCampaignApi(req, store, campaign);
  save();
  send(res, 200, { sent, errors, campaign: campaignView(campaign) });
});

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const __route = url.searchParams.get('__route');
  if (__route) { const q = url.searchParams; q.delete('__route'); url.pathname = __route; }
  try {
    await ensureDb();
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.pattern);
      if (m) { await r.fn(req, res, m, url); if (pendingSave) { await pendingSave; pendingSave = null; } return; }
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Rota não encontrada.' });
    // SPA: /, /c/<token>, /descadastrar/<token>
    const file = url.pathname === '/app.js' ? 'app.js' : url.pathname === '/styles.css' ? 'styles.css' : 'index.html';
    const full = path.join(ROOT, 'public', file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'text/plain' });
    res.end(fs.readFileSync(full));
    if (pendingSave) { await pendingSave; pendingSave = null; }
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Erro interno.' });
  }
}
const server = http.createServer(handler);
if (process.env.HOTSPOT_NO_LISTEN !== '1') {
  server.listen(PORT, () => console.log(`Hotspot Wi-Fi em http://localhost:${PORT}`));
}
export { server, handler, validPhone, validBirth, isBirthday };
export default handler;

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert';
import http from 'node:http';

// Mock da API oficial do WhatsApp (Meta): nenhum envio real nos testes.
const waCalls = [];
const waMock = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => { waCalls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ messages: [{ id: 'wamid.test' }] })); });
});
await new Promise(r => waMock.listen(0, '127.0.0.1', r));
const waBase = `http://127.0.0.1:${waMock.address().port}/v21.0`;

const PORT = 4199;
const DATA = '/tmp/hotspot-test-data.json';
fs.rmSync(DATA, { force: true });
const proc = spawn('node', ['server.mjs'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), HOTSPOT_DATA: DATA, HOTSPOT_SECRET: 'test-secret', WHATSAPP_GRAPH_BASE: waBase, HOTSPOT_ALLOW_TEST_IP: '1' },
  stdio: 'ignore',
});
const base = `http://localhost:${PORT}`;
let passed = 0;
const ok = (name, cond) => { assert(cond, name); passed++; console.log('ok -', name); };
async function req(path, opts = {}, token) {
  const { ip, ...rest } = opts;
  const r = await fetch(base + path, { ...rest, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(ip ? { 'x-test-client-ip': ip } : {}) } });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const post = (path, body, token, ip) => req(path, { method: 'POST', body: JSON.stringify(body), ip }, token);
const today = new Date();
const birthToday = `1990-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

try {
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

  // Master + loja pendente + ativação
  const master = await post('/api/master/setup', { password: 'master-senha-1' });
  ok('master criado', master.status === 201 && master.data.user.role === 'MASTER');
  const reg = await post('/api/stores/register', { storeName: 'Loja Teste', ownerName: 'Dona Teste', email: 'loja@teste.com', password: 'loja-senha-1', phone: '81999990000' });
  ok('loja nasce pendente', reg.status === 201);
  const blocked = await post('/api/login', { email: 'loja@teste.com', password: 'loja-senha-1' });
  ok('loja pendente não entra', blocked.status === 403);
  const stores = await req('/api/master/stores', {}, master.data.token);
  const storeId = stores.data.stores[0].id;
  const captiveToken = stores.data.stores[0].token;
  await post(`/api/master/stores/${storeId}/activate`, {}, master.data.token);
  const login = await post('/api/login', { email: 'loja@teste.com', password: 'loja-senha-1' });
  ok('loja ativa entra', login.status === 200);
  const storeToken = login.data.token;

  // Segunda loja para isolamento
  await post('/api/stores/register', { storeName: 'Outra Loja', ownerName: 'Outro', email: 'outra@teste.com', password: 'outra-senha-1' });
  const stores2 = await req('/api/master/stores', {}, master.data.token);
  const other = stores2.data.stores.find(s => s.name === 'Outra Loja');
  await post(`/api/master/stores/${other.id}/activate`, {}, master.data.token);
  const otherLogin = await post('/api/login', { email: 'outra@teste.com', password: 'outra-senha-1' });

  // Página cativa: validações e cadastro
  const pub = await req('/api/captive/' + captiveToken);
  ok('página cativa pública mostra a loja', pub.status === 200 && pub.data.store.name === 'Loja Teste');
  const noConsent = await post(`/api/captive/${captiveToken}/register`, { name: 'Ana', whatsapp: '(81) 98888-7777', birthDate: birthToday, consent: false });
  ok('sem consentimento não cadastra', noConsent.status === 400);
  const badPhone = await post(`/api/captive/${captiveToken}/register`, { name: 'Ana', whatsapp: '123', birthDate: birthToday, consent: true });
  ok('WhatsApp inválido recusado', badPhone.status === 400);
  const ana = await post(`/api/captive/${captiveToken}/register`, { name: 'Ana Silva', whatsapp: '(81) 98888-7777', birthDate: birthToday, consent: true });
  ok('cadastro libera e detecta aniversário hoje', ana.status === 201 && ana.data.birthdayToday === true && ana.data.coupon);
  await post(`/api/captive/${captiveToken}/register`, { name: 'Bruno', whatsapp: '81977776666', birthDate: '1995-01-15', consent: true });
  const again = await post(`/api/captive/${captiveToken}/register`, { name: 'Ana Silva', whatsapp: '81988887777', birthDate: birthToday, consent: true });
  ok('retorno do mesmo WhatsApp não duplica', again.status === 201);

  // Painel: contatos, aniversariantes, isolamento
  const contacts = await req(`/api/stores/${storeId}/contacts`, {}, storeToken);
  ok('painel lista 2 contatos', contacts.data.contacts.length === 2);
  const bday = await req(`/api/stores/${storeId}/contacts?filter=birthday-today`, {}, storeToken);
  ok('aniversariante do dia é a Ana', bday.data.contacts.length === 1 && bday.data.contacts[0].name === 'Ana Silva');
  const iso = await req(`/api/stores/${storeId}/contacts`, {}, otherLogin.data.token);
  ok('outra loja não vê contatos (isolamento)', iso.status === 403);
  const pubContacts = await req(`/api/stores/${storeId}/contacts`);
  ok('contatos não são públicos', pubContacts.status === 401);

  // Campanhas: aniversário e promoção com wa.me
  const camp = await post(`/api/stores/${storeId}/campaigns`, { type: 'BIRTHDAY' }, storeToken);
  ok('campanha de aniversário só para aniversariante', camp.status === 201 && camp.data.campaign.recipients.length === 1);
  ok('link wa.me com mensagem e cupom', camp.data.campaign.recipients[0].waLink.startsWith('https://wa.me/5581988887777') && decodeURIComponent(camp.data.campaign.recipients[0].waLink).includes('ANIVERSARIO10'));
  const promo = await post(`/api/stores/${storeId}/campaigns`, { type: 'PROMO', title: 'Promo' }, storeToken);
  ok('promoção vai para quem consentiu', promo.data.campaign.recipients.length === 2);
  const sent = await post(`/api/stores/${storeId}/campaigns/${promo.data.campaign.id}/mark-sent`, {}, storeToken);
  ok('marcar enviado fecha a campanha', sent.data.campaign.status === 'SENT');
  const apiNoCfg = await post(`/api/stores/${storeId}/campaigns/${camp.data.campaign.id}/send-api`, {}, storeToken);
  ok('API oficial sem configuração não dispara', apiNoCfg.status === 400);

  // Descadastro sai das campanhas
  const optOut = await post(ana.data.optOutUrl.replace('/descadastrar/', '/api/optout/'), {});
  ok('descadastro funciona', optOut.status === 200);
  const promo2 = await post(`/api/stores/${storeId}/campaigns`, { type: 'PROMO' }, storeToken);
  ok('descadastrado fora da campanha', promo2.data.campaign.recipients.length === 1);

  // Banner/imagem de campanha
  const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const badImg = await post(`/api/stores/${storeId}/campaigns`, { type: 'PROMO', images: [{ name: 'x.png', dataUrl: 'data:image/png;base64,aGVsbG8=' }] }, storeToken);
  ok('imagem falsa recusada', badImg.status === 400);
  const withBanner = await post(`/api/stores/${storeId}/campaigns`, { type: 'PROMO', title: 'Promo com banner', images: [{ name: 'banner.png', dataUrl: png1x1 }] }, storeToken);
  ok('campanha com banner criada sem expor dataUrl', withBanner.status === 201 && withBanner.data.campaign.images.length === 1 && !JSON.stringify(withBanner.data).includes('base64'));
  ok('WhatsApp inclui link da imagem', decodeURIComponent(withBanner.data.campaign.recipients[0].waLink).includes('/api/campaign-image/'));
  const imgRes = await fetch(base + withBanner.data.campaign.images[0].url);
  ok('imagem pública da promoção abre', imgRes.status === 200 && (imgRes.headers.get('content-type') || '').includes('image/png'));
  const captiveBanner = await req('/api/captive/' + captiveToken);
  ok('banner aparece na página do cliente', captiveBanner.data.banner?.title === 'Promo com banner');
  const otherCamps = await req(`/api/stores/${other.id}/campaigns`, {}, otherLogin.data.token);
  ok('banner isolado por loja', otherCamps.data.campaigns.length === 0);
  const styles = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  ok('banner inteiro sem corte (contain, proporção original)', /\.banner img,\.preview img\{[^}]*object-fit:contain/.test(styles) && /\.banner img,\.preview img\{[^}]*height:auto/.test(styles) && !/\.banner img,\.preview img\{[^}]*object-fit:cover/.test(styles));

  // Disparar para todos os contatos que aceitam promoções (fila assistida sem API)
  await post(`/api/captive/${captiveToken}/register`, { name: 'Carla Nova', whatsapp: '81966665555', birthDate: '1998-05-20', consent: true });
  const dispatch = await post(`/api/stores/${storeId}/campaigns/${withBanner.data.campaign.id}/dispatch-all`, {}, storeToken);
  const dispatchNames = dispatch.data.campaign.recipients.filter(r => !r.sentAt).map(r => r.name).sort();
  ok('disparar para todos: fila assistida só quem aceita promoções', dispatch.status === 200 && dispatch.data.mode === 'assisted' && dispatch.data.pending === 2 && dispatchNames.join() === 'Bruno,Carla Nova');
  ok('disparar para todos: mensagem leva banner', dispatch.data.campaign.recipients.every(r => decodeURIComponent(r.waLink).includes('/api/campaign-image/')));
  const dispatchOther = await post(`/api/stores/${other.id}/campaigns/${withBanner.data.campaign.id}/dispatch-all`, {}, otherLogin.data.token);
  ok('disparar para todos isolado por loja', dispatchOther.status === 404);
  const dispatchBday = await post(`/api/stores/${storeId}/campaigns/${camp.data.campaign.id}/dispatch-all`, {}, storeToken);
  ok('campanha de aniversário não dispara para todos', dispatchBday.status === 400);
  const bruno = dispatch.data.campaign.recipients.find(r => r.name === 'Bruno');
  const marked = await post(`/api/stores/${storeId}/campaigns/${withBanner.data.campaign.id}/mark-sent`, { contactId: bruno.contactId }, storeToken);
  ok('fila assistida marca enviado e sobra 1', marked.data.campaign.recipients.filter(r => !r.sentAt).length === 1 && marked.data.campaign.status === 'PARTIAL');

  // Boas-vindas: campanha ativa para novos cadastros, sem API fica em fila
  const welcomeCamp = await post(`/api/stores/${storeId}/campaigns`, { type: 'PROMO', title: 'Boas-vindas caipirinha', message: 'Olá, {nome}! Promo da {loja}: {cupom}', images: [{ name: 'banner.png', dataUrl: png1x1 }], welcome: true }, storeToken);
  ok('campanha marcada como boas-vindas', welcomeCamp.status === 201 && welcomeCamp.data.campaign.welcome === true);
  ok('destinatário traz texto limpo e imagem p/ compartilhar arquivo', welcomeCamp.data.campaign.recipients[0].shareText.includes('Promo da') && !welcomeCamp.data.campaign.recipients[0].shareText.includes('/api/campaign-image/') && welcomeCamp.data.campaign.recipients[0].imageUrls[0].includes('/api/campaign-image/'));
  const diego = await post(`/api/captive/${captiveToken}/register`, { name: 'Diego Novo', whatsapp: '81955554444', birthDate: '1999-03-10', consent: true });
  ok('novo cadastro sem API entra na fila de boas-vindas', diego.status === 201 && diego.data.welcome?.status === 'queued' && diego.data.welcome.images.length === 1);
  let campsNow = await req(`/api/stores/${storeId}/campaigns`, {}, storeToken);
  let welcomeNow = campsNow.data.campaigns.find(c => c.id === welcomeCamp.data.campaign.id);
  ok('fila registra novo cadastro aguardando', welcomeNow.recipients.some(r => r.name === 'Diego Novo' && !r.sentAt && r.autoStatus === 'queued-no-api') && welcomeNow.deliveries.at(-1).status === 'queued');
  const dashWelcome = await req(`/api/stores/${storeId}/dashboard`, {}, storeToken);
  ok('painel mostra boas-vindas ativa e API desligada', dashWelcome.data.store.welcomeCampaign?.title === 'Boas-vindas caipirinha' && dashWelcome.data.store.whatsappApi.configured === false);

  // Com API oficial configurada (mock): novo cadastro recebe template com imagem+texto
  await req(`/api/stores/${storeId}/settings`, { method: 'PUT', body: JSON.stringify({ whatsappApi: { phoneNumberId: '123456', token: 'token-teste', templateName: 'promo_boas_vindas', templateImage: true } }) }, storeToken);
  const elisa = await post(`/api/captive/${captiveToken}/register`, { name: 'Elisa Nova', whatsapp: '81944443333', birthDate: '2000-07-22', consent: true });
  ok('novo cadastro com API recebe automático', elisa.status === 201 && elisa.data.welcome?.status === 'sent' && elisa.data.welcome.channel === 'whatsapp-api-auto');
  const lastWa = waCalls.at(-1);
  const header = lastWa.body.template.components.find(c => c.type === 'header');
  ok('template leva imagem de verdade no cabeçalho', lastWa.url.includes('/123456/messages') && lastWa.body.to === '5581944443333' && header.parameters[0].type === 'image' && header.parameters[0].image.link.includes('/api/campaign-image/'));
  campsNow = await req(`/api/stores/${storeId}/campaigns`, {}, storeToken);
  welcomeNow = campsNow.data.campaigns.find(c => c.id === welcomeCamp.data.campaign.id);
  ok('entrega automática registrada no painel', welcomeNow.deliveries.at(-1).status === 'sent' && welcomeNow.recipients.find(r => r.name === 'Elisa Nova').channel === 'whatsapp-api-auto');
  // Retorno do mesmo cliente dispara de novo (cada conexão)
  const elisaAgain = await post(`/api/captive/${captiveToken}/register`, { name: 'Elisa Nova', whatsapp: '81944443333', birthDate: '2000-07-22', consent: true });
  ok('cada conexão dispara boas-vindas de novo', elisaAgain.data.welcome?.status === 'sent' && waCalls.length >= 2);
  // Outra loja sem boas-vindas não dispara
  const otherPub = await req('/api/master/stores', {}, master.data.token);
  const otherTokenCaptive = otherPub.data.stores.find(x => x.id === other.id).token;
  const fabio = await post(`/api/captive/${otherTokenCaptive}/register`, { name: 'Fabio', whatsapp: '81933332222', birthDate: '1992-01-01', consent: true });
  ok('loja sem boas-vindas não dispara', fabio.status === 201 && fabio.data.welcome === null);
  // Alternar boas-vindas pela campanha existente
  const toggleOff = await post(`/api/stores/${storeId}/campaigns/${welcomeCamp.data.campaign.id}/welcome`, { active: false }, storeToken);
  ok('desativar boas-vindas', toggleOff.data.campaign.welcome === false);
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  ok('envio assistido usa Web Share com arquivo e fallback wa.me', appJs.includes('navigator.canShare({ files })') && appJs.includes('new File(') && appJs.includes('window.open(recipient.waLink'));

  // Rede da loja: sem vínculo nada bloqueia; após vincular, só no Wi-Fi da loja
  const beforeBind = await req('/api/captive/' + captiveToken, { ip: '8.8.8.8' });
  ok('sem vínculo, página abre de qualquer rede (não bloqueia antes)', beforeBind.status === 200);
  const bindNoConfirm = await post(`/api/stores/${storeId}/network/bind`, {}, storeToken, '177.10.20.30');
  ok('vincular exige confirmação de estar no Wi-Fi da loja', bindNoConfirm.status === 400);
  const bind = await post(`/api/stores/${storeId}/network/bind`, { confirm: true }, storeToken, '177.10.20.30');
  ok('vincular rede da loja liga a trava', bind.status === 200 && bind.data.network.enabled === true && bind.data.network.currentAllowed === true);
  const inside = await req('/api/captive/' + captiveToken, { ip: '177.10.20.30' });
  ok('no Wi-Fi da loja a página abre', inside.status === 200 && inside.data.networkLocked === true);
  const outside = await req('/api/captive/' + captiveToken, { ip: '8.8.8.8' });
  ok('em outro Wi-Fi/4G a página bloqueia', outside.status === 403 && outside.data.networkBlocked === true && /Wi-Fi da loja/.test(outside.data.error));
  const outsideReg = await post(`/api/captive/${captiveToken}/register`, { name: 'Fora', whatsapp: '81922221111', birthDate: '1990-01-01', consent: true }, null, '8.8.8.8');
  ok('fora da rede não cadastra', outsideReg.status === 403);
  const insideReg = await post(`/api/captive/${captiveToken}/register`, { name: 'Dentro Loja', whatsapp: '81922221111', birthDate: '1990-01-01', consent: true }, null, '177.10.20.30');
  ok('na rede da loja cadastra', insideReg.status === 201);
  const panelOutside = await req(`/api/stores/${storeId}/dashboard`, { ip: '8.8.8.8' }, storeToken);
  ok('painel continua acessível fora da rede p/ renovar', panelOutside.status === 200 && panelOutside.data.store.network.enabled === true && panelOutside.data.store.network.currentAllowed === false);
  const forged = await fetch(base + '/api/captive/' + captiveToken, { headers: { 'x-forwarded-for': '177.10.20.30' } });
  ok('x-forwarded-for forjado não fura a trava', forged.status === 403);
  const bindSecond = await post(`/api/stores/${storeId}/network/bind`, { confirm: true, label: 'Segunda internet' }, storeToken, '177.10.20.31');
  ok('suporta mais de uma rede vinculada', bindSecond.data.network.ips.length === 2);
  const secondOk = await req('/api/captive/' + captiveToken, { ip: '177.10.20.31' });
  ok('segunda rede também abre', secondOk.status === 200);
  const localCfg = await req(`/api/stores/${storeId}/network`, { method: 'PUT', body: JSON.stringify({ localRanges: ['192.168.1.0/24'], gateway: '192.168.1.1' }), ip: '8.8.8.8' }, storeToken);
  ok('faixa local e gateway salvos', localCfg.status === 200 && localCfg.data.network.gateway === '192.168.1.1');
  const localOk = await req('/api/captive/' + captiveToken, { ip: '192.168.1.55' });
  ok('faixa local abre dentro da rede', localOk.status === 200);
  const unbindOne = await post(`/api/stores/${storeId}/network/unbind`, { ip: '177.10.20.31' }, storeToken, '8.8.8.8');
  ok('remover um vínculo mantém a trava', unbindOne.data.network.enabled === true && unbindOne.data.network.ips.length === 1);
  const otherNet = await req(`/api/stores/${storeId}/network`, { ip: '8.8.8.8' }, otherLogin.data.token);
  ok('rede isolada por loja', otherNet.status === 403);
  const appJsNet = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  ok('painel tem botão vincular esta rede', appJsNet.includes('Estou no Wi-Fi da loja, vincular esta rede'));
  const unbindAll = await post(`/api/stores/${storeId}/network/unbind`, {}, storeToken, '8.8.8.8');
  ok('remover vínculos desliga a trava', unbindAll.data.network.enabled === false);
  const afterUnbind = await req('/api/captive/' + captiveToken, { ip: '8.8.8.8' });
  ok('sem trava volta a abrir', afterUnbind.status === 200);

  // Exportação CSV
  const csvRes = await fetch(`${base}/api/stores/${storeId}/contacts.csv`, { headers: { Authorization: 'Bearer ' + storeToken } });
  const csv = await csvRes.text();
  ok('CSV exporta contatos', csv.includes('Ana Silva') && csv.includes('5581988887777'));

  console.log(`\n${passed} testes passaram.`);
} finally {
  proc.kill(); waMock.close();
  fs.rmSync(DATA, { force: true });
}

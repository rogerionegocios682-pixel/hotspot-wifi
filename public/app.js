const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const token = () => localStorage.getItem('hotspot_token');
const user = () => { try { return JSON.parse(localStorage.getItem('hotspot_user')); } catch { return null; } };
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: 'Bearer ' + token() } : {}), ...(opts.headers || {}) } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || 'Erro ' + r.status); e.data = data; e.status = r.status; throw e; }
  return data;
}
const maskPhone = (v) => {
  let d = v.replace(/\D/g, '').slice(0, 11);
  if (d.length > 6) return `(${d.slice(0,2)}) ${d.slice(2,7)}-${d.slice(7)}`;
  if (d.length > 2) return `(${d.slice(0,2)}) ${d.slice(2)}`;
  return d;
};
const fmtPhone = (p) => p && p.length === 13 ? `(${p.slice(2,4)}) ${p.slice(4,9)}-${p.slice(9)}` : p;
const fmtDate = (s) => s ? s.split('-').reverse().join('/') : '';
// Envio assistido com a imagem de verdade: usa o compartilhamento nativo do aparelho
// (Web Share API com arquivo). O usuário escolhe WhatsApp e o contato na folha do
// sistema — o navegador não permite pré-selecionar o destinatário com anexo.
// Sem suporte, cai para wa.me com link da imagem.
async function sharePromotion(recipient, campaign) {
  const text = recipient.shareText || String(recipient.text || '').replace(/\n\nVeja as? imagens? da promoção:[\s\S]*$/, '');
  const urls = recipient.imageUrls?.length ? recipient.imageUrls : (campaign?.images || []).map(im => im.url);
  if (urls.length && navigator.share && navigator.canShare) {
    try {
      const files = [];
      for (const [i, url] of urls.entries()) {
        const blob = await (await fetch(url)).blob();
        const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
        files.push(new File([blob], `promocao-${i + 1}.${ext}`, { type: blob.type || 'image/jpeg' }));
      }
      if (navigator.canShare({ files })) {
        await navigator.share({ files, text, title: campaign?.title || 'Promoção' });
        return 'shared';
      }
    } catch (e) {
      if (e.name === 'AbortError') return 'cancelled';
      // qualquer outra falha cai para o link abaixo
    }
  }
  window.open(recipient.waLink, '_blank');
  return 'link';
}
const shareButton = (cmp, r) => `<button class="btn whats" data-share="${esc(cmp.id)}:${esc(r.contactId)}">${(r.imageUrls?.length || cmp.images?.length) ? 'Enviar imagem no WhatsApp' : 'Enviar no WhatsApp'}</button>`;
function bindShareButtons(root, campaignsById) {
  root.querySelectorAll('[data-share]').forEach(b => b.onclick = async () => {
    const [cid, contactId] = b.dataset.share.split(':');
    const cmp = campaignsById[cid];
    const r = cmp?.recipients.find(x => x.contactId === contactId);
    if (!r) return;
    b.disabled = true;
    const how = await sharePromotion(r, cmp);
    b.disabled = false;
    if (how === 'shared') alert('Imagem compartilhada. Se enviou no WhatsApp, toque em Marcar enviado.');
  });
}

// ---------- Página cativa ----------
async function captive(captiveToken) {
  const params = new URLSearchParams(location.search);
  let store;
  let banner = null;
  try { const r = await api('/api/captive/' + captiveToken); store = r.store; banner = r.banner; }
  catch (e) {
    app.innerHTML = e.data?.networkBlocked
      ? `<div class="center"><div class="card" style="text-align:center"><h1>📶 ${esc(e.data.storeName || 'Wi-Fi da loja')}</h1>
         <div class="error">${esc(e.message)}</div>
         <p class="muted">Este hotspot é privado da rede da loja. Conecte no Wi-Fi da loja e abra o QR Code de novo.</p></div></div>`
      : `<div class="center"><div class="card"><h1>Wi-Fi</h1><div class="error">${esc(e.message)}</div></div></div>`;
    return; }
  document.title = 'Wi-Fi — ' + store.name;
  app.innerHTML = `<div class="center"><div class="card">
    ${store.logoUrl ? `<img class="logo" src="${esc(store.logoUrl)}" alt="">` : ''}
    <h1>${esc(store.name)}</h1><p class="muted">${esc(store.welcome)}</p>
    ${banner ? `<div class="banner"><strong>${esc(banner.title)}</strong>${banner.images.map(im => `<img src="${esc(im.url)}" alt="${esc(im.name || banner.title)}">`).join('')}</div>` : ''}
    <form id="f">
      <label>Seu nome</label><input name="name" required autocomplete="name" placeholder="Como podemos te chamar?">
      <label>WhatsApp</label><input name="whatsapp" required inputmode="tel" placeholder="(81) 99999-9999">
      <label>Data de nascimento</label><input name="birthDate" type="date" required>
      <label class="check"><input type="checkbox" name="consent" required>
        <span>Aceito receber promoções e novidades da ${esc(store.name)} pelo WhatsApp. Posso descadastrar quando quiser. (LGPD)</span></label>
      <div id="msg"></div>
      <button class="btn block" style="background:${esc(store.color)}">Conectar ao Wi-Fi</button>
    </form></div>
    <p class="muted" style="text-align:center">Hotspot Wi-Fi · Herculano Gestor</p></div>`;
  const form = document.getElementById('f');
  form.whatsapp.addEventListener('input', e => e.target.value = maskPhone(e.target.value));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('msg');
    try {
      const r = await api('/api/captive/' + captiveToken + '/register', { method: 'POST', body: JSON.stringify({
        name: form.name.value, whatsapp: form.whatsapp.value, birthDate: form.birthDate.value, consent: form.consent.checked }) });
      // Liberação no roteador: MikroTik usa $(link-login-only) via parâmetros; redirect genérico se informado.
      const mikrotik = params.get('link-login-only') || params.get('login-url');
      const redirect = params.get('dst') || params.get('redirect') || params.get('continue');
      app.innerHTML = `<div class="center"><div class="card" style="text-align:center">
        <h1>🎉 ${esc(r.message)}</h1>
        ${r.birthdayToday && r.coupon ? `<div class="ok">Feliz aniversário! Seu cupom: <strong>${esc(r.coupon)}</strong></div>` : ''}
        ${r.welcome ? `<div class="banner"><strong>${esc(r.welcome.campaignTitle)}</strong>
          ${(r.welcome.images || []).map(im => `<img src="${esc(im.url)}" alt="${esc(r.welcome.campaignTitle)}">`).join('')}
          <p>${esc(r.welcome.message || '')}</p>
          <p class="muted">${r.welcome.status === 'sent'
            ? '📲 Enviamos a imagem e o texto desta promoção para o seu WhatsApp.'
            : '📲 Esta promoção ficou registrada para a loja te enviar pelo WhatsApp.'}</p></div>` : ''}
        <p class="muted">Você já pode navegar. Fique de olho no WhatsApp: promoções e surpresas de aniversário chegam por lá.</p>
        ${mikrotik ? `<a class="btn block" href="${esc(mikrotik)}?dst=${encodeURIComponent(redirect || 'https://www.google.com')}">Liberar internet</a>` : ''}
        <p><a href="${esc(r.optOutUrl)}">Não quero receber promoções</a></p>
      </div></div>`;
      if (!mikrotik && redirect) setTimeout(() => location.href = redirect, 2500);
    } catch (err) { msg.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

// ---------- Descadastro ----------
async function optOut(t) {
  app.innerHTML = `<div class="center"><div class="card"><h1>Promoções</h1><div id="msg"></div>
    <button class="btn block" id="b">Confirmar descadastro</button></div></div>`;
  document.getElementById('b').onclick = async () => {
    try { const r = await api('/api/optout/' + t, { method: 'POST', body: '{}' });
      document.getElementById('msg').innerHTML = `<div class="ok">${esc(r.message)}</div>`;
    } catch (e) { document.getElementById('msg').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
}

// ---------- Login / cadastro / master ----------
function loginScreen(mode = 'login') {
  app.innerHTML = `<div class="center"><div class="card">
    <h1>Hotspot Wi-Fi</h1><p class="muted">Herculano Gestor — capte clientes pelo Wi-Fi e venda mais pelo WhatsApp.</p>
    <div class="tabs">
      <button data-m="login" class="${mode==='login'?'on':''}">Entrar</button>
      <button data-m="register" class="${mode==='register'?'on':''}">Nova loja</button>
      <button data-m="master" class="${mode==='master'?'on':''}">Acesso Master</button>
    </div><div id="msg"></div><form id="f"></form></div></div>`;
  app.querySelectorAll('[data-m]').forEach(b => b.onclick = () => loginScreen(b.dataset.m));
  const f = document.getElementById('f'); const msg = document.getElementById('msg');
  if (mode === 'login') f.innerHTML = `
    <label>E-mail</label><input name="email" type="email" required>
    <label>Senha</label><input name="password" type="password" required>
    <button class="btn block">Entrar</button>`;
  if (mode === 'register') f.innerHTML = `
    <label>Nome da loja</label><input name="storeName" required>
    <label>Responsável</label><input name="ownerName" required>
    <label>WhatsApp da loja</label><input name="phone" inputmode="tel">
    <label>E-mail</label><input name="email" type="email" required>
    <label>Senha</label><input name="password" type="password" required minlength="8">
    <button class="btn block">Cadastrar loja</button>
    <p class="muted">O cadastro nasce pendente e o administrador ativa.</p>`;
  if (mode === 'master') f.innerHTML = `
    <p class="muted">Administrador: Rogerio Herculano (${'rogerionegocios682@gmail.com'}). Primeiro acesso cria a senha master; depois, entre pela aba Entrar.</p>
    <label>Senha master</label><input name="password" type="password" required minlength="8">
    <button class="btn block">Criar senha master</button>`;
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(f));
    try {
      if (mode === 'register') {
        const r = await api('/api/stores/register', { method: 'POST', body: JSON.stringify(data) });
        msg.innerHTML = `<div class="ok">${esc(r.message)}</div>`; return;
      }
      const r = mode === 'master'
        ? await api('/api/master/setup', { method: 'POST', body: JSON.stringify(data) })
        : await api('/api/login', { method: 'POST', body: JSON.stringify(data) });
      localStorage.setItem('hotspot_token', r.token);
      localStorage.setItem('hotspot_user', JSON.stringify(r.user));
      panel();
    } catch (err) { msg.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  });
}

// ---------- Painel ----------
let currentTab = 'inicio';
async function panel() {
  const u = user();
  if (!u || !token()) return loginScreen();
  if (u.role === 'MASTER') return masterPanel();
  let dash;
  try { dash = await api(`/api/stores/${u.storeId}/dashboard`); }
  catch (e) { localStorage.clear(); return loginScreen(); }
  const store = dash.store;
  const captiveUrl = location.origin + '/c/' + store.token;
  app.innerHTML = `<div class="wrap">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <div><h1>${esc(store.name)}</h1><p class="muted">Hotspot Wi-Fi · Herculano Gestor</p></div>
      <button class="btn secondary" id="out">Sair</button></div>
    <div class="tabs">${[['inicio','Início'],['contatos','Contatos'],['campanhas','Campanhas'],['aniversario','Aniversários'],['config','Configurações']]
      .map(([k,l]) => `<button data-t="${k}" class="${currentTab===k?'on':''}">${l}</button>`).join('')}</div>
    <div id="content"></div></div>`;
  document.getElementById('out').onclick = () => { localStorage.clear(); loginScreen(); };
  app.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { currentTab = b.dataset.t; panel(); });
  const c = document.getElementById('content');
  if (currentTab === 'inicio') {
    c.innerHTML = `<div class="grid">
      ${[['Contatos captados',dash.stats.contacts],['Aceitam promoções',dash.stats.optedIn],['Aniversariantes hoje',dash.stats.birthdayToday],['Aniversariantes do mês',dash.stats.birthdayMonth],['Campanhas',dash.stats.campaigns]]
        .map(([l,v]) => `<div class="card"><div class="stat">${v}</div><div class="muted">${l}</div></div>`).join('')}
      </div>
      <div class="card"><h2>📲 Promoção automática para novos cadastros</h2>
      ${store.welcomeCampaign
        ? `<p><strong>${esc(store.welcomeCampaign.title)}</strong> é a promoção de boas-vindas ativa.${store.welcomeCampaign.queued ? ` ${store.welcomeCampaign.queued} envio(s) aguardando na fila.` : ''}</p>
           ${store.whatsappApi.configured
             ? '<p class="muted">API oficial do WhatsApp ligada: quem se cadastrar recebe imagem + texto automaticamente pelo template aprovado.</p>'
             : '<p class="muted">⚠️ API oficial do WhatsApp ainda não ligada: quem se cadastrar entra na fila da campanha para envio assistido com a imagem. Para automático de verdade, configure em Configurações (Meta Business, número dedicado e template aprovado com cabeçalho de imagem).</p>'}`
        : '<p class="muted">Nenhuma campanha marcada como boas-vindas. Crie uma campanha com banner e marque “Promoção de boas-vindas para novos cadastros”, ou ative numa campanha existente.</p>'}
      </div>
      <div class="card"><h2>🔒 Rede da loja (hotspot privado)</h2>
      ${store.network?.enabled
        ? `<p>Trava ligada: o cadastro do cliente <strong>só funciona no Wi-Fi da loja</strong> (${store.network.ips.length} rede(s) vinculada(s)). Em outro Wi-Fi ou no 4G, aparece “conecte no Wi-Fi da loja”.</p>
           <p class="muted">Você está agora na rede ${esc(store.network.currentIp || '')} — ${store.network.currentAllowed ? '✅ é uma rede vinculada' : '⚠️ não é a rede vinculada (o painel continua acessível para renovar)'}.</p>`
        : `<p class="muted">Ainda sem vínculo: o link/QR abre em qualquer internet. Para deixar privado, conecte no Wi-Fi da loja e vincule em <strong>Configurações → Rede da loja</strong>.</p>`}
      </div>
      <div class="card"><h2>Link do hotspot da loja</h2>
      <p class="muted">Configure este endereço no roteador (página cativa) ou compartilhe para testar:</p>
      <input readonly value="${esc(captiveUrl)}" onclick="this.select()">
      <p><button class="btn secondary" id="copy">Copiar link</button>
      <a class="btn whats" target="_blank" href="https://wa.me/?text=${encodeURIComponent('Conecte-se ao Wi-Fi da ' + store.name + ': ' + captiveUrl)}">Compartilhar no WhatsApp</a></p>
      <h3>QR Code para mesa e balcão</h3>
      <p class="muted">Imprima o cartaz e coloque na mesa/balcão. O cliente aponta a câmera, deixa WhatsApp e aniversário e recebe promoções e cupom de aniversário.</p>
      <div id="qrbox" style="text-align:center"></div>
      <p><button class="btn" id="poster">Imprimir cartaz com QR Code</button>
      <button class="btn secondary" id="qrdown">Baixar QR Code</button></p></div>
      ${dash.birthdayToday.length ? `<div class="card"><h2>🎂 Aniversariantes de hoje</h2>
        ${dash.birthdayToday.map(x => `<p>${esc(x.name)} · ${esc(fmtPhone(x.phone))}</p>`).join('')}
        <button class="btn" id="bday">Criar campanha de aniversário</button></div>` : ''}`;
    document.getElementById('copy').onclick = () => navigator.clipboard.writeText(captiveUrl);
    let qrSvg = '';
    fetch(`/api/stores/${u.storeId}/qr.svg?origin=${encodeURIComponent(location.origin)}`, { headers: { Authorization: 'Bearer ' + token() } })
      .then(r => r.text()).then(svg => { qrSvg = svg; document.getElementById('qrbox').innerHTML = svg.replace('<svg', '<svg style="width:220px;height:220px"'); }).catch(() => {});
    document.getElementById('qrdown').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([qrSvg], { type: 'image/svg+xml' }));
      a.download = 'qr-hotspot-' + store.name.replace(/\s+/g, '-').toLowerCase() + '.svg'; a.click();
    };
    document.getElementById('poster').onclick = () => {
      const w = window.open('', '_blank');
      w.document.write(`<html><head><title>Cartaz ${esc(store.name)}</title><style>body{font-family:Arial;text-align:center;padding:40px}h1{font-size:42px}p{font-size:22px}svg{width:420px;height:420px}</style></head><body>
      <h1>${esc(store.name)}</h1><p>📶 Aponte a câmera e conecte-se</p>${qrSvg}
      <p>Deixe seu WhatsApp e aniversário<br>e receba <b>promoções e cupom de aniversário</b> 🎂</p>
      <script>window.onload=()=>window.print()<\/script></body></html>`);
      w.document.close();
    };
    const b = document.getElementById('bday');
    if (b) b.onclick = async () => { await createCampaign(u.storeId, 'BIRTHDAY'); currentTab = 'campanhas'; panel(); };
  }
  if (currentTab === 'contatos') {
    c.innerHTML = `<div class="card"><h2>Disparar para todos os contatos</h2>
      <p class="muted">Escolha uma campanha cadastrada (com banner, se tiver) e dispare para todos que aceitam promoções (${dash.stats.optedIn} contato(s)). Quem descadastrou fica fora.</p>
      <label>Campanha</label><select id="dispatchCampaign"><option value="">Carregando campanhas…</option></select>
      <div id="dispatchPreview"></div>
      <div id="dispatchMsg"></div>
      <button class="btn block whats" id="dispatchAll">Disparar promoções/campanha para todos os contatos</button>
      <p class="muted">${store.whatsappApi.tokenConfigured
        ? 'API oficial do WhatsApp configurada: o disparo é automático por template aprovado.'
        : 'Sem API oficial, o envio é assistido em fila, contato a contato no WhatsApp, para não bloquear o número. Não é disparo em massa automático.'}</p>
      <div id="dispatchQueue"></div></div>
    <div class="card"><h2>Contatos</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="q" placeholder="Buscar nome ou WhatsApp" style="flex:2">
        <select id="filter" style="flex:1"><option value="">Todos</option><option value="opted-in">Aceitam promoções</option>
        <option value="birthday-today">Aniversário hoje</option><option value="birthday-month">Aniversário no mês</option></select>
        <button class="btn secondary" id="csv">Exportar CSV</button></div>
      <div id="list" style="margin-top:14px"></div></div>`;
    const load = async () => {
      const q = document.getElementById('q').value, filter = document.getElementById('filter').value;
      const { contacts } = await api(`/api/stores/${u.storeId}/contacts?q=${encodeURIComponent(q)}&filter=${filter}`);
      document.getElementById('list').innerHTML = contacts.length ? `<table><tr><th>Nome</th><th>WhatsApp</th><th>Nascimento</th><th>Promoções</th><th>Visitas</th></tr>
        ${contacts.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(fmtPhone(x.phone))}</td><td>${esc(fmtDate(x.birthDate))}</td>
        <td>${x.consent ? '✅ sim' : 'descadastrado'}</td><td>${x.visits || 1}</td></tr>`).join('')}</table>`
        : '<p class="muted">Nenhum contato ainda. Compartilhe o link do hotspot.</p>';
    };
    document.getElementById('q').oninput = load;
    document.getElementById('filter').onchange = load;
    document.getElementById('csv').onclick = async () => {
      const r = await fetch(`/api/stores/${u.storeId}/contacts.csv`, { headers: { Authorization: 'Bearer ' + token() } });
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = 'contatos-hotspot.csv'; a.click();
    };
    load();
    // Disparar campanha cadastrada para todos que aceitam promoções
    const dispatchSel = document.getElementById('dispatchCampaign');
    const dispatchMsg = document.getElementById('dispatchMsg');
    const dispatchQueue = document.getElementById('dispatchQueue');
    let dispatchCampaigns = [];
    const renderDispatchPreview = () => {
      const cmp = dispatchCampaigns.find(x => x.id === dispatchSel.value);
      document.getElementById('dispatchPreview').innerHTML = cmp
        ? `${cmp.images?.length ? `<div class="preview">${cmp.images.map(im => `<figure><img src="${esc(im.url)}" alt="${esc(im.name || cmp.title)}"></figure>`).join('')}</div>` : ''}
           <p class="muted">${esc(cmp.message || '')}</p>` : '';
    };
    const renderQueue = (cmp) => {
      const pending = cmp.recipients.filter(r => !r.sentAt);
      const sentCount = cmp.recipients.filter(r => r.sentAt).length;
      dispatchQueue.innerHTML = pending.length
        ? `<h3>Fila de envio assistido — ${sentCount} enviado(s), ${pending.length} aguardando</h3>
           <p class="muted">Abra o WhatsApp de cada contato, confirme o envio lá e toque em Marcar enviado. Um por vez, para não bloquear o número.</p>
           ${pending.map(r => `<p>${esc(r.name)} · ${esc(fmtPhone(r.phone))} ${r.autoStatus === 'queued-no-api' ? '· novo cadastro aguardando' : ''} ${r.autoError ? '· erro API: ' + esc(r.autoError) : ''}
             ${shareButton(cmp, r)}
             <button class="btn secondary" data-dispatch-sent="${esc(r.contactId)}">Marcar enviado</button></p>`).join('')}
           <p class="muted">Com imagem, o botão abre o compartilhamento do aparelho: escolha WhatsApp e o contato para anexar a foto de verdade. Sem suporte, abre o wa.me com link.</p>`
        : `<div class="ok">Todos os contatos que aceitam promoções já receberam esta campanha. ✅</div>`;
      bindShareButtons(dispatchQueue, { [cmp.id]: cmp });
      dispatchQueue.querySelectorAll('[data-dispatch-sent]').forEach(b => b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await api(`/api/stores/${u.storeId}/campaigns/${cmp.id}/mark-sent`, { method: 'POST', body: JSON.stringify({ contactId: b.dataset.dispatchSent }) });
          renderQueue(r.campaign);
        } catch (e) { dispatchMsg.innerHTML = `<div class="error">${esc(e.message)}</div>`; b.disabled = false; }
      });
    };
    api(`/api/stores/${u.storeId}/campaigns`).then(({ campaigns }) => {
      dispatchCampaigns = campaigns.filter(x => x.type !== 'BIRTHDAY');
      dispatchSel.innerHTML = dispatchCampaigns.length
        ? dispatchCampaigns.map(x => `<option value="${esc(x.id)}">${esc(x.title)}${x.images?.length ? ' (com banner)' : ''}</option>`).join('')
        : '<option value="">Nenhuma campanha cadastrada — crie na aba Campanhas</option>';
      renderDispatchPreview();
    }).catch(e => { dispatchMsg.innerHTML = `<div class="error">${esc(e.message)}</div>`; });
    dispatchSel.onchange = renderDispatchPreview;
    document.getElementById('dispatchAll').onclick = async () => {
      const cmp = dispatchCampaigns.find(x => x.id === dispatchSel.value);
      if (!cmp) { dispatchMsg.innerHTML = '<div class="error">Crie uma campanha na aba Campanhas primeiro.</div>'; return; }
      if (!confirm(`Disparar "${cmp.title}" para todos os contatos que aceitam promoções?`)) return;
      const btn = document.getElementById('dispatchAll'); btn.disabled = true;
      try {
        const r = await api(`/api/stores/${u.storeId}/campaigns/${cmp.id}/dispatch-all`, { method: 'POST', body: '{}' });
        if (r.mode === 'api') {
          dispatchMsg.innerHTML = `<div class="ok">Disparo pela API oficial: ${r.sent} enviado(s)${r.errors?.length ? ', ' + r.errors.length + ' erro(s)' : ''}. ${r.pending} aguardando.</div>`;
          if (r.pending) renderQueue(r.campaign); else dispatchQueue.innerHTML = '';
        } else {
          dispatchMsg.innerHTML = `<div class="ok">Fila pronta: ${r.pending} contato(s) que aceitam promoções aguardando envio assistido.</div>`;
          renderQueue(r.campaign);
        }
      } catch (e) { dispatchMsg.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
      btn.disabled = false;
    };
  }
  if (currentTab === 'campanhas' || currentTab === 'aniversario') {
    const isBday = currentTab === 'aniversario';
    c.innerHTML = `<div class="card"><h2>${isBday ? '🎂 Aniversário automático' : 'Nova campanha'}</h2>
      <label>Título</label><input id="title" value="${isBday ? 'Aniversariantes do dia' : 'Promoção da semana'}">
      <label>Mensagem (use {nome}, {loja}, {cupom})</label>
      <textarea id="message" rows="4">${esc(isBday ? store.birthdayMessage : store.promoMessage)}</textarea>
      <label>Banner / imagens da campanha (opcional, até 3)</label>
      <input id="images" type="file" accept="image/png,image/jpeg,image/webp" multiple>
      <p class="muted">PNG, JPG ou WebP. A imagem é reduzida automaticamente, aparece no histórico e na página do cliente. No envio assistido, o botão compartilha a imagem de verdade pelo aparelho; sem suporte, vai o link.</p>
      ${isBday ? '' : `<label class="check"><input type="checkbox" id="welcome">
        <span><strong>Promoção de boas-vindas para novos cadastros</strong> — quem preencher e conectar recebe esta imagem + texto. Automático só com API oficial do WhatsApp ligada; sem API, entra na fila assistida.</span></label>`}
      <div id="preview" class="preview"></div>
      <div id="msg"></div>
      <button class="btn block" id="create">${isBday ? 'Gerar fila de aniversariantes de hoje' : 'Criar campanha para quem aceita promoções'}</button>
      <p class="muted">Envio assistido: toque em Enviar em cada contato e confirme no WhatsApp. Com a API oficial configurada, o disparo é automático por template aprovado.</p></div>
      <div id="history"></div>`;
    let campaignImages = [];
    const renderPreview = () => {
      document.getElementById('preview').innerHTML = campaignImages.map((im, i) =>
        `<figure><img src="${im.dataUrl}" alt=""><figcaption>${esc(im.name)} <button type="button" class="btn secondary" data-remove="${i}">Remover</button></figcaption></figure>`).join('');
      document.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => { campaignImages.splice(Number(b.dataset.remove), 1); renderPreview(); });
    };
    document.getElementById('images').onchange = async (e) => {
      try {
        const files = [...e.target.files].slice(0, 3 - campaignImages.length);
        for (const f of files) campaignImages.push(await compressImage(f));
        renderPreview();
      } catch (err) { document.getElementById('msg').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
      e.target.value = '';
    };
    document.getElementById('create').onclick = async () => {
      try { await createCampaign(u.storeId, isBday ? 'BIRTHDAY' : 'PROMO', document.getElementById('title').value, document.getElementById('message').value, campaignImages, document.getElementById('welcome')?.checked); panel(); }
      catch (e) { document.getElementById('msg').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    const { campaigns } = await api(`/api/stores/${u.storeId}/campaigns`);
    document.getElementById('history').innerHTML = campaigns.map(cmp => `<div class="card">
      <h2>${esc(cmp.title)} ${cmp.welcome ? '📲 boas-vindas ativa' : ''}</h2>
      ${cmp.type !== 'BIRTHDAY' ? `<p><button class="btn secondary" data-welcome="${cmp.id}:${cmp.welcome ? 'off' : 'on'}">${cmp.welcome ? 'Desativar boas-vindas' : 'Ativar como boas-vindas p/ novos cadastros'}</button></p>` : ''}
      ${cmp.deliveries?.length ? `<p class="muted">Novos cadastros: ${cmp.deliveries.slice(-5).reverse().map(d => `${esc(d.name)} — ${d.status === 'sent' ? '✅ enviado automático' : d.status === 'error' ? '⚠️ erro API' : '⏳ na fila'}`).join(' · ')}</p>` : ''}
      ${cmp.images?.length ? `<div class="preview">${cmp.images.map(im => `<figure><img src="${esc(im.url)}" alt="${esc(im.name || cmp.title)}"></figure>`).join('')}</div>` : ''}
      <p class="muted">${new Date(cmp.createdAt).toLocaleString('pt-BR')} · ${cmp.recipients.length} destinatários · ${esc(cmp.status)}</p>
      ${cmp.recipients.map(r => `<p>${esc(r.name)} · ${esc(fmtPhone(r.phone))} ${r.sentAt ? '✅ enviado' + (r.channel === 'whatsapp-api-auto' ? ' automático' : '') :
        `${shareButton(cmp, r)}
         <button class="btn secondary" data-sent="${cmp.id}:${r.contactId}">Marcar enviado</button>
         ${r.autoStatus === 'queued-no-api' ? '<span class="muted">novo cadastro aguardando (sem API oficial)</span>' : ''}${r.autoError ? `<span class="muted">erro API: ${esc(r.autoError)}</span>` : ''}`}</p>`).join('') || '<p class="muted">Sem destinatários.</p>'}
      ${store.whatsappApi.tokenConfigured && cmp.recipients.some(r => !r.sentAt) ? `<button class="btn" data-api="${cmp.id}">Disparar pela API oficial</button>` : ''}
      </div>`).join('') || '<div class="card muted">Nenhuma campanha ainda.</div>';
    bindShareButtons(c, Object.fromEntries(campaigns.map(x => [x.id, x])));
    c.querySelectorAll('[data-welcome]').forEach(b => b.onclick = async () => {
      const [cid, mode] = b.dataset.welcome.split(':');
      await api(`/api/stores/${u.storeId}/campaigns/${cid}/welcome`, { method: 'POST', body: JSON.stringify({ active: mode === 'on' }) }); panel();
    });
    c.querySelectorAll('[data-sent]').forEach(b => b.onclick = async () => {
      const [cid, contactId] = b.dataset.sent.split(':');
      await api(`/api/stores/${u.storeId}/campaigns/${cid}/mark-sent`, { method: 'POST', body: JSON.stringify({ contactId }) }); panel();
    });
    c.querySelectorAll('[data-api]').forEach(b => b.onclick = async () => {
      try { const r = await api(`/api/stores/${u.storeId}/campaigns/${b.dataset.api}/send-api`, { method: 'POST', body: '{}' });
        alert('Enviados pela API: ' + r.sent); panel();
      } catch (e) { alert(e.message); }
    });
  }
  if (currentTab === 'config') {
    c.innerHTML = `<div class="card"><h2>Configurações da loja e do hotspot</h2><form id="f">
      <label>Nome da loja</label><input name="name" value="${esc(store.name)}">
      <label>URL da logomarca</label><input name="logoUrl" value="${esc(store.logoUrl)}" placeholder="https://...">
      <label>Cor principal</label><input name="color" type="color" value="${esc(store.color)}">
      <label>Mensagem de boas-vindas</label><input name="welcome" value="${esc(store.welcome)}">
      <label>Cupom de aniversário</label><input name="birthdayCoupon" value="${esc(store.coupon)}">
      <label>Mensagem de aniversário</label><textarea name="birthdayMessage" rows="3">${esc(store.birthdayMessage)}</textarea>
      <label>Mensagem de promoção</label><textarea name="promoMessage" rows="3">${esc(store.promoMessage)}</textarea>
      <h2 style="margin-top:22px">API oficial do WhatsApp Business (opcional)</h2>
      <p class="muted">Para a promoção chegar <strong>automaticamente com imagem + texto</strong> quando o cliente se cadastrar, e para disparo em massa. Falta ligar: 1) conta Meta Business verificada, 2) número dedicado na API oficial, 3) template de marketing aprovado <strong>com cabeçalho de imagem</strong> e variáveis nome/loja/campanha, 4) preencher os campos abaixo. Sem isso, novos cadastros ficam na fila assistida com a imagem.</p>
      <div class="${store.whatsappApi.configured ? 'ok' : 'error'}">${store.whatsappApi.configured ? '✅ API oficial configurada: boas-vindas automática ligada.' : '⚠️ API oficial não configurada: automático desligado, fila assistida ativa.'}</div>
      <label>ID do número (Phone Number ID)</label><input name="phoneNumberId" value="${esc(store.whatsappApi.phoneNumberId)}">
      <label>Token de acesso ${store.whatsappApi.tokenConfigured ? '(já configurado; preencha só para trocar)' : ''}</label><input name="waToken" type="password">
      <label>Nome do template aprovado</label><input name="templateName" value="${esc(store.whatsappApi.templateName)}">
      <label class="check"><input type="checkbox" name="templateImage" ${store.whatsappApi.templateImage ? 'checked' : ''}>
        <span>Template tem cabeçalho de imagem (envia a foto da promoção, não só link)</span></label>
      <div id="msg"></div><button class="btn block">Salvar configurações</button></form>
      <p><button class="btn secondary" id="regen">Gerar novo link do hotspot</button></p></div>
    <div class="card"><h2>🔒 Rede da loja — hotspot privado pelo Wi-Fi</h2>
      <p class="muted">Com a rede vinculada, a página do cliente e o cadastro <strong>só funcionam para quem está no Wi-Fi da loja</strong>. Em outro Wi-Fi ou no 4G, o cliente vê “conecte no Wi-Fi da loja” e não cadastra. O painel continua acessível de qualquer lugar, para você renovar se o IP da loja mudar.</p>
      <p>Você está agora na rede: <strong>${esc(store.network?.currentIp || '—')}</strong>
      ${store.network?.enabled ? (store.network.currentAllowed ? '✅ rede vinculada' : '⚠️ esta não é a rede vinculada') : '(ainda sem vínculo — nada está bloqueado)'}</p>
      <div id="netMsg"></div>
      <button class="btn block" id="bindNet">Estou no Wi-Fi da loja, vincular esta rede</button>
      ${store.network?.ips?.length ? `<h3>Redes vinculadas</h3>
        ${store.network.ips.map(e => `<p>📶 ${esc(e.ip)} · ${esc(e.label || '')}<br>
          <span class="muted">vinculada em ${esc(fmtDate(String(e.addedAt || '').slice(0,10)))} · vale até ${esc(fmtDate(String(e.expiresAt || '').slice(0,10)))}</span>
          <button class="btn secondary" data-unbind="${esc(e.ip)}">Remover</button></p>`).join('')}
        <p><button class="btn secondary" id="unbindAll">Desligar trava e remover vínculos</button></p>` : ''}
      <form id="netForm">
        <label>Faixa local da loja (opcional, MikroTik/UniFi) — ex.: 192.168.1.0/24</label>
        <input name="localRanges" value="${esc((store.network?.localRanges || []).join(', '))}" placeholder="192.168.1.0/24">
        <label>Gateway do roteador (opcional) — ex.: 192.168.1.1</label>
        <input name="gateway" value="${esc(store.network?.gateway || '')}" placeholder="192.168.1.1">
        <label>Adicionar outro IP público da loja (opcional, se tiver 2 internets)</label>
        <input name="addIp" placeholder="177.10.20.30">
        <button class="btn secondary">Salvar rede local</button>
      </form>
      <p class="muted">Se a internet da loja trocar de IP, conecte no Wi-Fi da loja, entre no painel e toque de novo em “vincular esta rede”. Com MikroTik/UniFi, a liberação real da internet continua pelo roteador; esta trava impede cadastro fora da rede.</p>
    </div>`;
    document.getElementById('f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      try {
        await api(`/api/stores/${u.storeId}/settings`, { method: 'PUT', body: JSON.stringify({ ...d,
          whatsappApi: { phoneNumberId: d.phoneNumberId, templateName: d.templateName, token: d.waToken, templateImage: d.templateImage === 'on' } }) });
        document.getElementById('msg').innerHTML = '<div class="ok">Salvo.</div>';
      } catch (err) { document.getElementById('msg').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
    });
    document.getElementById('regen').onclick = async () => {
      if (!confirm('Gerar novo link invalida o atual no roteador. Continuar?')) return;
      await api(`/api/stores/${u.storeId}/settings`, { method: 'PUT', body: JSON.stringify({ regenerateToken: true }) }); panel();
    };
    document.getElementById('bindNet').onclick = async () => {
      if (!confirm('Você está conectado no Wi-Fi da loja agora?\n\nAo vincular, o cadastro do cliente só vai funcionar nesta rede. Em outro Wi-Fi ou no 4G, não cadastra.')) return;
      try {
        const r = await api(`/api/stores/${u.storeId}/network/bind`, { method: 'POST', body: JSON.stringify({ confirm: true, label: 'Wi-Fi da loja' }) });
        alert(r.message); panel();
      } catch (e) { document.getElementById('netMsg').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    c.querySelectorAll('[data-unbind]').forEach(b => b.onclick = async () => {
      if (!confirm('Remover esta rede vinculada?')) return;
      await api(`/api/stores/${u.storeId}/network/unbind`, { method: 'POST', body: JSON.stringify({ ip: b.dataset.unbind }) }); panel();
    });
    const unbindAll = document.getElementById('unbindAll');
    if (unbindAll) unbindAll.onclick = async () => {
      if (!confirm('Desligar a trava? O link/QR volta a abrir em qualquer internet.')) return;
      await api(`/api/stores/${u.storeId}/network/unbind`, { method: 'POST', body: '{}' }); panel();
    };
    document.getElementById('netForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      try {
        await api(`/api/stores/${u.storeId}/network`, { method: 'PUT', body: JSON.stringify({
          localRanges: String(d.localRanges || '').split(',').map(x => x.trim()).filter(Boolean),
          gateway: d.gateway || '', addIps: d.addIp ? [d.addIp] : [] }) });
        panel();
      } catch (err) { document.getElementById('netMsg').innerHTML = `<div class="error">${esc(err.message)}</div>`; }
    });
  }
}
async function createCampaign(storeId, type, title, message, images = [], welcome = false) {
  return api(`/api/stores/${storeId}/campaigns`, { method: 'POST', body: JSON.stringify({ type, title, message, images, welcome }) });
}
async function compressImage(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Envie imagem PNG, JPG ou WebP.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Imagem muito grande. Escolha uma de até 8MB.');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / bitmap.width, 1200 / bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  if (dataUrl.length > 1_200_000) dataUrl = canvas.toDataURL('image/jpeg', 0.62);
  if (dataUrl.length > 1_200_000) throw new Error('Imagem ainda ficou grande após reduzir. Tente outra imagem.');
  return { name: file.name, dataUrl };
}
async function masterPanel() {
  const { stores } = await api('/api/master/stores');
  app.innerHTML = `<div class="wrap"><div style="display:flex;justify-content:space-between;align-items:center">
    <div><h1>Painel Master</h1><p class="muted">Rogerio Herculano · Hotspot Wi-Fi</p></div>
    <button class="btn secondary" id="out">Sair</button></div>
    <div class="card"><h2>Lojas</h2>
    ${stores.length ? `<table><tr><th>Loja</th><th>Responsável</th><th>Contatos</th><th>Status</th><th>Ação</th></tr>
      ${stores.map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.ownerName)}</td><td>${s.contacts}</td><td>${esc(s.status)}</td>
      <td>${s.status === 'ACTIVE' ? `<button class="btn secondary" data-a="deactivate:${s.id}">Desativar</button>`
        : `<button class="btn" data-a="activate:${s.id}">Ativar</button>`}</td></tr>`).join('')}</table>`
      : '<p class="muted">Nenhuma loja cadastrada.</p>'}</div></div>`;
  document.getElementById('out').onclick = () => { localStorage.clear(); loginScreen(); };
  app.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
    const [action, id] = b.dataset.a.split(':');
    await api(`/api/master/stores/${id}/${action}`, { method: 'POST', body: '{}' }); masterPanel();
  });
}

// ---------- Rotas ----------
const path = location.pathname;
if (path.startsWith('/c/')) captive(path.split('/')[2]);
else if (path.startsWith('/descadastrar/')) optOut(path.split('/')[2]);
else if (token() && user()) panel();
else loginScreen();

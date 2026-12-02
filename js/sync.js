/* =====================================================================
   Sincronizar vários celulares pelo Telegram (grátis, sem servidor)
   - Um grupo do Telegram só para isso, com o robô como administrador.
   - Cada celular guarda ali uma cópia (arquivo fixado) e confere a cada
     poucos minutos se há uma cópia mais nova de outro celular.
   - As informações são MESCLADAS item a item (o mais recente vence),
     então dá para os dois celulares mexerem.
   - As fotos dos documentos vão como arquivos e são baixadas quando
     alguém abre o documento no outro celular.
   ===================================================================== */
const SYNC_SHARED = ['patientName', 'targets', 'fam', 'exportFreq', 'exportBackup', 'groupName', 'groupLink', 'tgToken', 'tgChat', 'tgChatTitle', 'tgBot', 'syncChat', 'syncChatTitle'];
const syncReady = () => !!(cfg().syncOn && cfg().syncChat && cfg().tgToken);
let syncBusy = false, syncErr = '', syncApplying = false, syncTimer = null;
state.syncMeta = state.syncMeta || { lastMsgId: null, lastPushAt: null, lastPullAt: null, cfgJson: '' };

const sharedCfg = () => { const o = {}; for (const k of SYNC_SHARED) o[k] = cfg()[k]; return o; };
function stampOf(x) { return [x.updatedAt, x.undoneAt, x.takenAt, x.at, x.createdAt].filter(Boolean).sort().pop() || ''; }
function snapshot() {
  return { app: 'agenda-medica-sync', v: 1, at: new Date().toISOString(), device: cfg().deviceId, deviceName: cfg().deviceName || '', cfgAt: cfg().cfgAt || '', shared: sharedCfg(),
    meds: state.meds.filter(x => !x.sample), doses: state.doses.filter(x => !x.sample), appts: state.appts.filter(x => !x.sample), vitals: state.vitals.filter(x => !x.sample),
    docs: state.docs.map(d => ({ ...d, pages: (d.pages || []).map(p => ({ imageId: p.imageId, tgFile: p.tgFile || null, lines: p.lines || [] })) })),
    deleted: state.deleted || {} };
}
function mergeList(key, R, tomb) {
  let changed = false, localNewer = false; const L = state[key] || [], map = new Map(L.map(x => [x.id, x])), rids = new Set();
  for (const r of R || []) {
    rids.add(r.id); if (!r.id || tomb[r.id] || r.sample) continue;
    const l = map.get(r.id);
    if (!l) { L.push(r); changed = true; continue; }
    const sr = stampOf(r), sl = stampOf(l);
    if (key === 'meds') { // compras: junta as dos dois celulares
      const all = new Map(); for (const b of [...(l.purchases || []), ...(r.purchases || [])]) { const o = all.get(b.id); all.set(b.id, o ? { ...o, ...b, deleted: o.deleted || b.deleted } : b); }
      const merged = [...all.values()];
      if (merged.length !== (l.purchases || []).length) changed = true;
      if (merged.length !== (r.purchases || []).length) localNewer = true;
      if (sr > sl) { Object.assign(l, r); changed = true; } else if (sl > sr) localNewer = true;
      l.purchases = merged; continue;
    }
    if (key === 'docs') { // não perde as fotos locais nem o arquivo já enviado
      const lp = l.pages || [];
      if (sr > sl) { Object.assign(l, r, { pages: (r.pages || []).map((p, i) => ({ ...(lp[i] || {}), ...p, tgFile: p.tgFile || (lp[i] || {}).tgFile || null })) }); changed = true; }
      else if (sl > sr) localNewer = true;
      continue;
    }
    if (sr > sl) { Object.assign(l, r); changed = true; } else if (sl > sr) localNewer = true;
  }
  if (L.some(x => !rids.has(x.id) && !tomb[x.id] && !x.sample)) localNewer = true;
  state[key] = L.filter(x => !tomb[x.id]);
  return { changed, localNewer };
}
function mergeState(R) {
  let changed = false, localNewer = false; const tomb = state.deleted = state.deleted || {};
  for (const [id, at] of Object.entries(R.deleted || {})) if (!tomb[id] || tomb[id] < at) { tomb[id] = at; changed = true; }
  for (const id of Object.keys(tomb)) if (!(R.deleted || {})[id]) localNewer = true;
  for (const key of ['meds', 'appts', 'doses', 'vitals', 'docs']) { const r = mergeList(key, R[key], tomb); changed = changed || r.changed; localNewer = localNewer || r.localNewer; }
  if ((R.cfgAt || '') > (cfg().cfgAt || '')) { Object.assign(cfg(), R.shared || {}); cfg().cfgAt = R.cfgAt; changed = true; }
  else if ((cfg().cfgAt || '') > (R.cfgAt || '')) localNewer = true;
  return { changed, localNewer };
}
function quietSave() { syncApplying = true; try { save(); } finally { syncApplying = false; } }

/* ---------- envio e recebimento ---------- */
async function uploadMissingImages() {
  let n = 0;
  for (const d of state.docs) for (const p of d.pages || []) {
    if (p.tgFile || !p.imageId || n >= 8) continue;
    const src = await IDB.get(p.imageId).catch(() => null); if (!src) continue;
    const blob = await (await fetch(src)).blob();
    const msg = await tgUpload({ chat_id: cfg().syncChat, caption: `🖼️ ${d.kind}: ${d.title}`.slice(0, 200), disable_notification: true }, blob, `${p.imageId}.jpg`);
    p.tgFile = msg.document ? msg.document.file_id : null; d.updatedAt = new Date().toISOString(); n++;
  }
  if (n) quietSave();
}
async function fetchTgFile(fileId) {
  const f = await tgApi('getFile', { file_id: fileId });
  const r = await fetch(`https://api.telegram.org/file/bot${cfg().tgToken}/${f.file_path}`);
  if (!r.ok) throw new Error('não consegui baixar o arquivo'); return r;
}
async function pullSync(quiet) {
  if (!syncReady() || !navigator.onLine) return { changed: false };
  const chat = await tgApi('getChat', { chat_id: cfg().syncChat }), pin = chat.pinned_message;
  if (!pin || !pin.document || pin.message_id === state.syncMeta.lastMsgId) return { changed: false };
  const remote = await (await fetchTgFile(pin.document.file_id)).json();
  if (remote.app !== 'agenda-medica-sync') return { changed: false };
  const res = mergeState(remote);
  state.syncMeta.lastMsgId = pin.message_id; state.syncMeta.lastPullAt = new Date().toISOString(); state.syncMeta.cfgJson = JSON.stringify(sharedCfg());
  quietSave();
  if (res.changed) { applyLook(); render(); if (!quiet) toast(`🔄 Atualizado com ${remote.deviceName || 'o outro celular'}`); }
  if (res.localNewer) scheduleSyncPush(5000);
  return res;
}
async function pushSync() {
  if (!syncReady() || !navigator.onLine || syncBusy) return;
  syncBusy = true;
  try {
    await pullSync(true);
    await uploadMissingImages();
    const blob = new Blob([JSON.stringify(snapshot())], { type: 'application/json' });
    const msg = await tgUpload({ chat_id: cfg().syncChat, caption: `🔄 Cópia da Agenda Médica (${cfg().deviceName || 'celular'}) — não apague nem desafixe`, disable_notification: true }, blob, 'agenda-sincronizacao.json');
    try { await tgApi('pinChatMessage', { chat_id: cfg().syncChat, message_id: msg.message_id, disable_notification: true }); syncErr = ''; }
    catch (e) { syncErr = 'O robô precisa ser administrador do grupo de sincronização, com permissão de fixar e apagar mensagens.'; }
    const prev = state.syncMeta.lastMsgId;
    if (prev && prev !== msg.message_id) tgApi('deleteMessage', { chat_id: cfg().syncChat, message_id: prev }).catch(() => {});
    state.syncMeta.lastMsgId = msg.message_id; state.syncMeta.lastPushAt = new Date().toISOString(); quietSave();
  } catch (e) { syncErr = navigator.onLine ? e.message : 'sem internet'; }
  finally { syncBusy = false; renderSyncStatus(); }
}
function scheduleSyncPush(ms = 15000) { if (!syncReady()) return; clearTimeout(syncTimer); syncTimer = setTimeout(pushSync, ms); }

HOOKS.save.push(() => {
  if (syncApplying || !syncReady()) return;
  const cj = JSON.stringify(sharedCfg()); if (cj !== state.syncMeta.cfgJson) { state.syncMeta.cfgJson = cj; cfg().cfgAt = new Date().toISOString(); }
  scheduleSyncPush();
});
HOOKS.tick.push(() => { if (syncReady()) pullSync().catch(e => { syncErr = e.message; }); });
HOOKS.visible.push(() => { if (syncReady()) pullSync().catch(() => {}); });
HOOKS.boot.push(() => { if (syncReady()) pullSync().catch(() => {}); });
window.addEventListener('online', () => { if (syncReady()) scheduleSyncPush(3000); });

/* Foto que ficou em outro celular: baixa quando o documento é aberto */
const _pageSrc = pageSrc;
pageSrc = async function (pg) {
  const local = await _pageSrc(pg); if (local || !pg || !pg.tgFile || !syncReady() || !navigator.onLine) return local;
  try {
    const blob = await (await fetchTgFile(pg.tgFile)).blob();
    const src = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
    if (!pg.imageId) pg.imageId = uid('img'); await IDB.put(pg.imageId, src); return src;
  } catch (e) { return null; }
};

/* ---------- código para o outro celular ---------- */
function joinCode() {
  const c = cfg(), j = { k: c.tgToken, c: c.tgChat, n: c.tgChatTitle, b: c.tgBot, s: c.syncChat, sn: c.syncChatTitle, p: c.patientName };
  return 'AGENDA1:' + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(j)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function readJoinCode(txt) {
  const m = String(txt || '').match(/AGENDA1:([A-Za-z0-9_-]+)/); if (!m) return null;
  try { const b = atob(m[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(m[1].length / 4) * 4, '=')); return JSON.parse(new TextDecoder().decode(Uint8Array.from(b, ch => ch.charCodeAt(0)))); } catch (e) { return null; }
}
function qrSvg(text) { try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 5, margin: 3, scalable: true }); } catch (e) { return ''; } }

/* ---------- telas ---------- */
document.body.insertAdjacentHTML('beforeend', `<div class="modal" id="mSync" role="dialog" aria-modal="true"><div class="box">
  <div class="box-h"><h3 id="syT">🔄 Usar em mais de um celular</h3><button class="x" data-act="syncClose" aria-label="Fechar">✕</button></div>
  <div class="wz-prog" id="syProg"></div><div id="syBody"></div></div></div>`);
const SY = { step: 0, poll: null, found: [], chat: null };
function syncCloseAll() { clearInterval(SY.poll); closeModal('mSync'); }
async function findSyncGroup() {
  try {
    const ups = await tgApi('getUpdates', { allowed_updates: ['message', 'my_chat_member'] }), last = {};
    for (const u of ups) {
      const mc = u.my_chat_member, msg = u.message, chat = (mc || msg || {}).chat;
      if (!chat || !['group', 'supergroup'].includes(chat.type) || String(chat.id) === String(cfg().tgChat)) continue;
      last[chat.id] = { id: String(chat.id), title: chat.title, in: !mc || !['left', 'kicked'].includes(mc.new_chat_member.status) };
    }
    SY.found = Object.values(last).filter(g => g.in);
    if (!SY.chat && SY.found.length === 1) SY.chat = SY.found[0];
    if (SY.chat) { clearInterval(SY.poll); renderSync(); }
    else { const el = $('#syFound'); if (el) el.innerHTML = syFoundHtml(); }
  } catch (e) { const el = $('#syFound'); if (el) el.textContent = '⚠️ ' + (navigator.onLine ? e.message : 'sem internet'); }
}
const syFoundHtml = () => SY.found.length > 1 ? 'Toque no grupo de sincronização:' + SY.found.map(g => `<button class="opt" data-act="syPick" data-id="${g.id}">${esc(g.title)}</button>`).join('') : '⏳ Procurando o grupo...';
async function checkAdmin(chatId) {
  const me = await tgApi('getMe'), m = await tgApi('getChatMember', { chat_id: chatId, user_id: me.id });
  return m.status === 'administrator' && m.can_pin_messages !== false && m.can_delete_messages !== false;
}
function renderSync() {
  const st = SY.step, bot = cfg().tgBot;
  $('#syProg').innerHTML = [0, 1, 2].map(i => `<span class="${i <= st ? 'on' : ''}"></span>`).join('');
  let h = '';
  if (syncReady() && st === 0) {
    h = `<div class="banner b-info">✅ Sincronização ligada no grupo <b>${esc(cfg().syncChatTitle || '')}</b>.<br><span class="small">Última cópia enviada: ${state.syncMeta.lastPushAt ? fmtDT(state.syncMeta.lastPushAt) : '—'} • recebida: ${state.syncMeta.lastPullAt ? fmtDT(state.syncMeta.lastPullAt) : '—'}</span>${syncErr ? `<br>⚠️ ${esc(syncErr)}` : ''}</div>
      <div class="fg"><label>Nome deste celular</label><input class="fc" id="syName" value="${esc(cfg().deviceName || '')}" placeholder="Ex.: Celular da mãe, Celular da Fernanda"></div>
      <button class="btn btn-ok btn-wide" data-act="syShowCode">📲 Mostrar o código para outro celular</button>
      <div class="acts"><button class="btn btn-2 btn-sm" data-act="syncNowBtn">🔄 Sincronizar agora</button><button class="btn btn-2 btn-sm" data-act="syncOff">🔌 Desligar neste celular</button></div>`;
  } else if (st === 0) {
    h = !tgReady() ? `<div class="banner b-warn">Primeiro ligue o <b>grupo da família no Telegram</b> (⚙️ Ajustes → Grupo da família no Telegram). A sincronização usa o mesmo robô.</div>
      <p>Já tem a Agenda em outro celular? Use o código de lá:</p><button class="btn btn-ok btn-wide" data-act="syncJoin">📷 Entrar com o código do outro celular</button>`
      : `<p><b>Como funciona:</b> o app guarda uma cópia de tudo num <b>grupo do Telegram só para isso</b>. Os outros celulares pegam essa cópia sozinhos, a cada poucos minutos e ao abrir o app.</p>
      <div class="card"><div>✅ Grátis, sem cadastro</div><div>✅ Os dois celulares podem anotar: o app junta tudo</div><div>✅ As fotos dos documentos também passam</div></div>
      <p class="small muted">Use um grupo <b>separado</b> do grupo da família, para não encher a conversa de arquivos.</p>
      <button class="btn btn-ok btn-wide" data-act="syNext">Começar ➡️</button>
      <p style="margin-top:14px">Este é o <b>segundo</b> celular?</p><button class="btn btn-2 btn-wide" data-act="syncJoin">📷 Entrar com o código do outro celular</button>`;
  }
  if (st === 1) h = `<h3 style="margin:4px 0 10px">👥 O grupo de sincronização</h3>
    <ol class="steps"><li>No Telegram, crie um grupo novo: ✏️ → <b>Novo grupo</b> → adicione só você (ou quem também vai usar o app) → nome:${copyBtn('Agenda Médica – Sincronização')}</li>
    <li>Volte aqui e toque no botão. Escolha o grupo novo e <b>confirme o robô como administrador</b>.<br><a class="btn btn-pri btn-sm" style="margin-top:6px" href="https://t.me/${esc(bot)}?startgroup=sync&admin=pin_messages+delete_messages" target="_blank" rel="noopener">➕ Colocar o robô como administrador</a></li>
    <li>Volte para este app. Ele encontra o grupo sozinho.</li></ol>
    <div class="card" id="syFound">${SY.chat ? `✅ Grupo encontrado: <b>${esc(SY.chat.title)}</b>` : syFoundHtml()}</div>
    ${SY.chat ? `<button class="btn btn-ok btn-wide" data-act="syActivate">✅ Ligar a sincronização</button>` : `<button class="btn btn-2 btn-wide" data-act="sySearch">🔄 Procurar de novo</button>`}
    <details style="margin-top:8px"><summary>O robô não virou administrador?</summary><div class="small">No grupo: toque no nome do grupo → <b>Administradores</b> → <b>Adicionar administrador</b> → escolha o robô → deixe marcado <b>Fixar mensagens</b> e <b>Apagar mensagens</b> → Salvar.</div></details>`;
  if (st === 2) { const code = joinCode();
    h = `<h3 style="margin:4px 0 10px">📲 Agora, no outro celular</h3>
    <ol class="steps"><li>Instale a Agenda Médica no outro celular.</li><li>Mande o código abaixo para o outro celular <b>numa conversa só sua</b> (ex.: “Mensagens salvas” do Telegram). Toque em <b>📋 Copiar o código</b>.</li><li>No outro celular, toque em <b>“Já uso a Agenda em outro celular”</b> e cole o código.</li></ol>
    <p class="small muted">Ou aponte a câmera comum do outro celular para o QR Code abaixo e copie o texto que aparecer.</p>
    <div style="background:#fff;padding:10px;border-radius:12px;max-width:300px;margin:0 auto">${qrSvg(code)}</div>
    <p class="small muted">⚠️ O código dá acesso aos dados: não poste em grupos.</p>
    <div class="acts"><button class="btn btn-2 btn-sm" data-act="tgCopy" data-id="${esc(code)}">📋 Copiar o código</button><button class="btn btn-ok btn-sm" data-act="syncClose">✅ Pronto</button></div>`; }
  $('#syBody').innerHTML = h; $('#mSync .box').scrollTop = 0;
  clearInterval(SY.poll);
  if (st === 1 && !SY.chat) { findSyncGroup(); SY.poll = setInterval(findSyncGroup, 4000); setTimeout(() => clearInterval(SY.poll), 180000); }
}
function renderSyncStatus() {
  const el = $('#syncStatus'); if (!el) return;
  el.innerHTML = syncReady() ? `✅ Ligada (${esc(cfg().syncChatTitle || 'grupo')})${syncErr ? `<br>⚠️ ${esc(syncErr)}` : ''}` : 'Desligada. Ligue para usar a mesma agenda em mais de um celular.';
}
async function joinWith(text) {
  const j = readJoinCode(text); if (!j || !j.k || !j.s) { toast('❌ Código inválido. Copie o código inteiro (começa com AGENDA1:).'); return false; }
  clearSamples(true); // celular novo: tira os exemplos antes de receber os dados de verdade
  const c = cfg(); Object.assign(c, { tgToken: j.k, tgChat: j.c || '', tgChatTitle: j.n || '', tgBot: j.b || '', syncChat: String(j.s), syncChatTitle: j.sn || '', syncOn: true });
  if (j.p) c.patientName = j.p;
  state.syncMeta.lastMsgId = null; save();
  toast('🔄 Buscando as informações do outro celular...');
  try { const r = await pullSync(true); render(); speak(r.changed ? 'Pronto! Este celular já tem as mesmas informações do outro.' : 'Ligado. Ainda não achei a cópia do outro celular: abra o app lá, com internet.'); }
  catch (e) { toast('⚠️ ' + e.message); }
  return true;
}
async function scanJoinQr() {
  const bs = plug('BarcodeScanner') || plug('BarcodeScanning');
  if (!bs) return null;
  try {
    const av = await bs.isGoogleBarcodeScannerModuleAvailable(); if (!av.available) { toast('Baixando o leitor de QR Code (só na primeira vez)...'); await bs.installGoogleBarcodeScannerModule(); await new Promise(r => setTimeout(r, 4000)); }
  } catch (e) {}
  const r = await bs.scan({ formats: ['QR_CODE'] });
  return ((r.barcodes || [])[0] || {}).rawValue || '';
}
Object.assign(ACT, {
  syncOpen: () => { SY.step = 0; SY.chat = null; SY.found = []; openModal('mSync'); renderSync(); },
  syncClose: () => syncCloseAll(),
  syNext: () => { SY.step = 1; renderSync(); },
  sySearch: () => findSyncGroup(),
  syPick: id => { SY.chat = SY.found.find(g => g.id === id) || SY.chat; renderSync(); },
  syActivate: async () => {
    try { if (!(await checkAdmin(SY.chat.id))) { toast('⚠️ O robô ainda não é administrador do grupo. Veja a ajuda abaixo.'); return; } }
    catch (e) { toast('⚠️ ' + e.message); return; }
    const c = cfg(); c.syncChat = SY.chat.id; c.syncChatTitle = SY.chat.title; c.syncOn = true; if (!c.deviceName) c.deviceName = c.role === 'acompanhante' ? 'Celular de quem acompanha' : 'Celular da paciente';
    save(); toast('🔄 Enviando a primeira cópia...'); await pushSync();
    if (syncErr) { toast('⚠️ ' + syncErr); return; }
    SY.step = 2; renderSync(); renderSyncStatus();
  },
  syShowCode: () => { const n = ($('#syName') || {}).value; if (n != null) { cfg().deviceName = n.trim(); save(); } SY.step = 2; renderSync(); },
  syncNowBtn: async () => { toast('🔄 Sincronizando...'); await pullSync(); await pushSync(); renderSync(); toast(syncErr ? '⚠️ ' + syncErr : '✅ Sincronizado'); },
  syncOff: () => { if (!confirm('Desligar a sincronização neste celular? Os dados continuam aqui.')) return; cfg().syncOn = false; save(); renderSync(); renderSyncStatus(); },
  syncJoin: async () => {
    let txt = null;
    if (NATIVE) { try { txt = await scanJoinQr(); } catch (e) { if (!/cancel/i.test(e.message || '')) toast('Não consegui abrir a câmera. Cole o código.'); } }
    if (!txt) txt = prompt('Cole aqui o código do outro celular (começa com AGENDA1:)');
    if (!txt) return;
    if (await joinWith(txt)) {
      const papel = confirm('Este celular é de QUEM ACOMPANHA (filho, cuidador)?\n\nOK = sim, de quem acompanha (sem alarmes de remédio)\nCancelar = é da pessoa que toma os remédios');
      cfg().role = papel ? 'acompanhante' : 'paciente'; cfg().notif.dose = !papel; cfg().deviceName = papel ? 'Celular de quem acompanha' : 'Celular da paciente';
      cfg().onboarded = true; save(); $('#wizard').classList.remove('open'); syncCloseAll(); applyLook(); render();
    }
  }
});

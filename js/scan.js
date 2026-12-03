/* =====================================================================
   Ler fotos de documentos
   1) Fotografa (scanner do Google no Android: recorta e endireita; no navegador: câmera/galeria)
   2) Reconhece o texto no próprio celular (ML Kit, sem internet)
   3) Interpreta: receita, marcação de consulta/exame, nota fiscal, comprovante da farmácia
   4) Opcional: IA (Gemini ou Claude) para letra à mão
   5) Mostra tudo para a pessoa conferir antes de salvar
   ===================================================================== */
const SCAN_KINDS = {
  auto: ['🔍', 'Não sei o tipo: descobrir sozinho', 'O app lê o papel ou o PDF e descobre se é receita, exame, consulta ou nota'],
  receita: ['📝', 'Receita médica', 'Cadastra os remédios com dose, horários e para que serve'],
  consulta: ['📅', 'Consulta ou exame (marcação ou pedido)', 'Coloca na agenda com data, local, exames e preparo'],
  nota: ['🧾', 'Nota fiscal ou cupom da farmácia', 'Anota quanto pagou e soma ao estoque'],
  farmacia: ['🏥', 'Comprovante da Farmácia Popular / Cidadã', 'Agenda as próximas retiradas gratuitas'],
  outro: ['📄', 'Resultado de exame, laudo, atestado', 'Guarda em PDF e lê em voz alta']
};
let SCAN = null;

/* ---------- captura ---------- */
async function shrinkImg(img, max = 1800, q = 0.82) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', q);
}
function scanProgress(msg, pct) {
  $('#scT').textContent = '📷 Lendo o documento';
  $('#scBody').innerHTML = `<p style="font-weight:800">${esc(msg)}</p><div class="progress"><div style="width:${Math.round((pct || 0) * 100)}%"></div></div><p class="small muted">Pode levar alguns segundos.</p>`;
  if (!$('#mScan').classList.contains('open')) openModal('mScan');
}
async function installScanner(ds) {
  scanProgress('Baixando o leitor de documentos do Google (só na primeira vez)...', 0.05);
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('demorou demais')), 180000);
    ds.addListener('googleDocumentScannerModuleInstallProgress', ev => {
      if (ev.progress != null) scanProgress('Baixando o leitor de documentos...', ev.progress / 100);
      if (ev.state === 4) { clearTimeout(t); res(); } if (ev.state === 5 || ev.state === 3) { clearTimeout(t); rej(new Error('falhou o download')); }
    });
    ds.installGoogleDocumentScannerModule().catch(e => { clearTimeout(t); rej(e); });
  }).finally(() => ds.removeAllListeners().catch(() => {}));
}
async function scanNative(multi) {
  const ds = plug('DocumentScanner'), fsys = plug('Filesystem');
  try { const av = await ds.isGoogleDocumentScannerModuleAvailable(); if (!av.available) await installScanner(ds); } catch (e) { console.warn(e); }
  closeModal('mScan');
  crumb.set('scanner');
  let r; try { r = await ds.scanDocument({ galleryImportAllowed: true, pageLimit: multi ? 10 : 1, resultFormats: 'JPEG', scannerMode: 'FULL' }); } finally { crumb.clear(); }
  const out = [];
  for (const uri of r.scannedImages || []) {
    const f = await fsys.readFile({ path: uri }), img = await loadImg('data:image/jpeg;base64,' + f.data);
    out.push({ uri, ow: img.naturalWidth, oh: img.naturalHeight, src: await shrinkImg(img) });
  }
  return out;
}
function pickImages(multi) {
  return new Promise(res => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = !!multi;
    inp.style.display = 'none'; document.body.appendChild(inp);
    const done = v => { inp.remove(); res(v); };
    inp.addEventListener('cancel', () => done([]));
    inp.addEventListener('change', async () => {
      const out = [];
      for (const f of [...inp.files].slice(0, 10)) { try { const url = URL.createObjectURL(f), img = await loadImg(url); out.push({ src: await shrinkImg(img) }); URL.revokeObjectURL(url); } catch (e) {} }
      done(out);
    });
    inp.click();
  });
}
/* Marca o que está sendo aberto: se o app fechar no meio, na próxima abertura sabemos o que foi */
const crumb = {
  set(v) { try { localStorage.setItem('am_crumb', JSON.stringify({ v, at: Date.now() })); } catch (e) {} },
  clear() { try { localStorage.removeItem('am_crumb'); } catch (e) {} }
};
const isCancel = e => /cancel|no image|no images|user denied|dismiss/i.test((e && (e.message || e.code)) || String(e || ''));
/** Câmera oficial do Android (padrão). source: CAMERA ou PHOTOS */
async function camShot(source) {
  const cam = plug('Camera'); if (!cam) throw new Error('câmera indisponível');
  crumb.set('camera:' + source);
  try {
    if (source === 'PHOTOS') { const r = await cam.pickImages({ quality: 85, limit: 10, width: 2200, correctOrientation: true }); return (r.photos || []).map(p => ({ path: p.path || p.webPath, format: p.format })); }
    const p = await cam.getPhoto({ quality: 85, resultType: 'uri', source: 'CAMERA', width: 2200, correctOrientation: true, saveToGallery: false });
    return [{ path: p.path || p.webPath, format: p.format }];
  } finally { crumb.clear(); }
}
async function pathToPage(ph) {
  let src;
  try { const f = await plug('Filesystem').readFile({ path: ph.path }); src = `data:image/${/png/i.test(ph.format || '') ? 'png' : 'jpeg'};base64,` + f.data; }
  catch (e) { src = window.Capacitor.convertFileSrc ? window.Capacitor.convertFileSrc(ph.path) : ph.path; }
  const img = await loadImg(src);
  return { uri: /^file:|^\//.test(ph.path || '') ? ph.path : null, ow: img.naturalWidth, oh: img.naturalHeight, src: await shrinkImg(img) };
}
let capSession = null;
/** Tela para fotografar uma ou várias páginas, com câmera, galeria ou scanner do Google */
function captureSession(multi = true) {
  if (capSession) capSession.end([]);
  return new Promise(resolve => {
    const pages = []; let busy = false;
    const draw = () => {
      $('#scT').textContent = '📷 Fotografar';
      $('#scBody').innerHTML = `<p>${pages.length ? `<b>✅ ${pages.length} página(s).</b> ${multi ? 'Tem mais páginas? Fotografe de novo.' : ''}` : 'Coloque o papel numa mesa com boa luz e fotografe de cima, com o papel inteiro aparecendo.'}</p>
        <div class="row" style="gap:6px;margin-bottom:10px">${pages.map(p => `<img class="thumb" src="${p.src}" alt="página">`).join('')}</div>
        ${pages.pdfOrig ? `<p class="small muted">📎 ${esc(pages.pdfOrig.name)}${pages.some(p => p.fromPdf) ? ' — texto do PDF lido ✅' : ''}</p>` : ''}
        ${busy ? '<p class="muted">⏳ Preparando a foto...</p>' : ''}
        <div class="acts" style="flex-direction:column">
          ${pages.length ? `<button class="btn btn-ok" data-cap="DONE">✅ Pronto: ler ${pages.length} página(s)</button>` : ''}
          ${!pages.length || multi ? `<button class="btn ${pages.length ? 'btn-2' : 'btn-ok'}" data-cap="CAMERA">📷 ${pages.length ? 'Fotografar outra página' : 'Tirar foto'}</button>
          <button class="btn btn-2" data-cap="PHOTOS">🖼️ Escolher da galeria</button>
          <button class="btn btn-2" data-cap="FILE">📎 Anexar arquivo (PDF ou foto)</button>
          ${cfg().useScanner && plug('DocumentScanner') ? '<button class="btn btn-2" data-cap="SCANNER">📄 Scanner do Google (recorta sozinho)</button>' : ''}` : ''}
          <button class="btn btn-2 btn-sm" data-cap="CANCEL">Cancelar</button>
        </div>`;
      if (!$('#mScan').classList.contains('open')) openModal('mScan');
    };
    const onClick = async e => {
      const b = e.target.closest('[data-cap]'); if (!b || busy) return;
      const a = b.dataset.cap;
      if (a === 'DONE' || a === 'CANCEL') { end(a === 'DONE' ? pages : []); return; }
      busy = true; draw();
      try {
        if (a === 'SCANNER') pages.push(...await scanNative(multi));
        else if (a === 'FILE') { const got = await pickFiles(multi); pages.push(...got); if (got.pdfOrig && !pages.pdfOrig) pages.pdfOrig = got.pdfOrig; }
        else if (!plug('Camera')) pages.push(...await pickImages(multi));
        else for (const ph of await camShot(a)) pages.push(await pathToPage(ph));
      } catch (err) { if (!isCancel(err)) { logProblem('foto: ' + (err.message || err)); toast('⚠️ Não consegui pegar a foto: ' + (err.message || err)); } }
      finally { busy = false; draw(); }
    };
    const end = v => { $('#scBody').removeEventListener('click', onClick); capSession = null; if (!v.length) closeModal('mScan'); if (v.length && pages.pdfOrig) v.pdfOrig = pages.pdfOrig; resolve(v); };
    capSession = { end };
    $('#scBody').addEventListener('click', onClick); draw();
  });
}
async function capturePages({ multi = true } = {}) {
  if (NATIVE && plug('Camera')) return captureSession(multi);
  if (NATIVE && plug('DocumentScanner') && cfg().useScanner) { try { return await scanNative(multi); } catch (e) { if (isCancel(e)) return []; } }
  return captureSession(multi);
}
/* Se o Android fechou o app para economizar memória enquanto a câmera estava aberta, recupera a foto */
if (NATIVE && plug('App')) plug('App').addListener('appRestoredResult', async ev => {
  crumb.clear();
  if (ev.pluginId !== 'Camera' || !ev.success || !ev.data) return;
  const kind = localStorage.getItem('am_scan_kind') || 'outro';
  try {
    const phs = ev.methodName === 'pickImages' ? (ev.data.photos || []).map(p => ({ path: p.path || p.webPath, format: p.format })) : [{ path: ev.data.path || ev.data.webPath, format: ev.data.format }];
    const pages = []; for (const ph of phs) pages.push(await pathToPage(ph));
    toast('📷 Foto recuperada. Continuando...'); await processScan(kind, pages);
  } catch (e) { logProblem('recuperar foto: ' + e.message); }
});

/* ---------- reconhecer texto no celular ---------- */
async function ocrPage(p) {
  const tr = plug('TextRecognition'); if (!tr) return false;
  let path = p.uri, ow = p.ow, oh = p.oh;
  if (!path) {
    const w = await plug('Filesystem').writeFile({ path: `ocr_${uid('p')}.jpg`, data: p.src.split(',')[1], directory: 'CACHE' });
    path = w.uri; const img = await loadImg(p.src); ow = img.naturalWidth; oh = img.naturalHeight;
  }
  let r;
  try { r = await tr.processImage({ path }); }
  catch (e) {
    if (!p.src || !p.uri) throw e;
    const w = await plug('Filesystem').writeFile({ path: `ocr_${uid('p')}.jpg`, data: p.src.split(',')[1], directory: 'CACHE' });
    const img = await loadImg(p.src); ow = img.naturalWidth; oh = img.naturalHeight; r = await tr.processImage({ path: w.uri });
  }
  const lines = [];
  for (const b of r.blocks || []) for (const l of b.lines || []) {
    const bb = l.boundingBox;
    lines.push(bb ? { t: l.text, x: bb.left / ow, y: bb.top / oh, w: (bb.right - bb.left) / ow, h: (bb.bottom - bb.top) / oh } : { t: l.text, x: 0, y: 0, w: 0, h: 0 });
  }
  lines.sort((a, b) => Math.abs(a.y - b.y) < Math.min(a.h || 0.01, b.h || 0.01) * 0.5 ? a.x - b.x : a.y - b.y);
  p.lines = lines; p.text = r.text || lines.map(l => l.t).join('\n');
  return true;
}
async function ocrPages(pages, onStep) {
  if (!NATIVE || !plug('TextRecognition')) return false;
  for (let i = 0; i < pages.length; i++) { if (pages[i].lines && pages[i].lines.length) continue; if (onStep) onStep(i); crumb.set('leitura'); try { await ocrPage(pages[i]); } catch (e) { logProblem('leitura do texto: ' + (e.message || e)); } finally { crumb.clear(); } }
  return true;
}
/** Reconhece o texto de um documento já guardado (sem bloquear a tela) */
async function ocrDocInBackground(doc, force) {
  let changed = false;
  for (const pg of doc.pages || []) {
    if (pg.lines && pg.lines.length && !force) continue;
    const src = await pageSrc(pg); if (!src) continue;
    const p = { src };
    try {
      if (NATIVE && plug('TextRecognition')) await ocrPage(p);
      else if (aiReady()) { const j = await aiExtract('texto', [p]); p.lines = String(j.texto || '').split(/\n+/).filter(Boolean).map(t => ({ t, x: 0, y: 0, w: 0, h: 0 })); }
      else { if (force) toast('O reconhecimento de texto funciona no app Android, ou com a leitura por IA ligada em ⚙️ Ajustes.'); return; }
    } catch (e) { if (force) toast('⚠️ Não consegui ler: ' + e.message); continue; }
    if (p.lines && p.lines.length) { pg.lines = p.lines; changed = true; }
  }
  if (changed) { doc.updatedAt = new Date().toISOString(); save(); render(); if (force) toast('✅ Texto reconhecido'); }
  else if (force) toast('Não encontrei texto legível nesta foto.');
}
window.capturePages = capturePages; window.ocrPages = ocrPages; window.ocrDocInBackground = ocrDocInBackground;

/* ---------- IA opcional ---------- */
const aiReady = () => { const a = cfg().ai || {}; return !!(a.provider && a.key && a.consent); };
const AI_TIPOS = FORMS.map(f => f[0]).join(', ');
const AI_PROMPT = {
  receita: `Você lê receitas médicas brasileiras (inclusive manuscritas). Responda SOMENTE com JSON neste formato:
{"medico":"","crm":"","especialidade":"","data":"AAAA-MM-DD","remedios":[{"nome":"nome como está escrito (marca ou genérico)","generico":"princípio ativo, se souber","dose":"ex.: 50mg","tipo":"um destes: ${AI_TIPOS}","quantidade_por_vez":1,"horarios":["08:00"],"dias":"todos | semana:1,3,5 (0=domingo) | intervalo:2","duracao_dias":null,"com_comida":"Tanto faz | Em jejum | Antes da refeição | Junto com a refeição | Depois da refeição | Antes de dormir","para_que_serve":"","instrucoes":"posologia como está escrita"}],"texto":"transcrição completa"}
Regras: "de 8 em 8 horas" = ["08:00","16:00","00:00"]; "12 em 12" = ["08:00","20:00"]; "1x ao dia" = ["08:00"]; "à noite" = ["21:00"]; "uso contínuo" => duracao_dias null. Se não tiver certeza de um campo, deixe vazio. Não invente remédios.`,
  consulta: `Leia este papel de marcação de consulta ou exame (Brasil). Responda SOMENTE com JSON:
{"tipo":"Consulta | Retorno | Exame de laboratório | Exame de imagem | Vacina | Outro","descricao":"o que é; se for pedido de exames, liste os nomes dos exames separados por vírgula","especialidade":"","medico":"","data":"AAAA-MM-DD","hora":"HH:MM","local":"nome e endereço","preparo":"jejum, o que levar etc.","texto":"transcrição completa"}`,
  nota: `Leia esta nota fiscal ou cupom de farmácia (Brasil). Responda SOMENTE com JSON:
{"loja":"","data":"AAAA-MM-DD","itens":[{"descricao":"","quantidade":1,"unidades_por_caixa":null,"valor_total":0.0}],"total":0.0,"texto":"transcrição completa"}
valor_total é o valor pago por aquele item (número com ponto decimal). unidades_por_caixa: ex. 30 para "C/30" ou "30 comprimidos".`,
  farmacia: `Leia este comprovante de retirada de remédio gratuito (Farmácia Popular, Farmácia Cidadã ou posto de saúde, Brasil). Responda SOMENTE com JSON:
{"programa":"Farmácia Popular | Farmácia Cidadã | Posto de saúde / UBS | Outro programa","local":"","proxima_retirada_data":"AAAA-MM-DD","proxima_retirada_hora":"HH:MM","intervalo_dias":30,"remedios":[{"nome":"","quantidade":0}],"texto":"transcrição completa"}`,
  texto: `Transcreva todo o texto deste documento em português, na ordem de leitura. Responda SOMENTE com JSON: {"texto":"","titulo":"título curto do documento","tipo":"Receita | Pedido de exame | Resultado de exame | Laudo | Atestado | Outro","medico":"","data":"AAAA-MM-DD"}`
};
function parseJsonLoose(t) { const m = String(t || '').match(/\{[\s\S]*\}/); return JSON.parse(m ? m[0] : t); }
async function aiExtract(kind, pages) {
  const a = cfg().ai || {}; if (!aiReady()) throw new Error('leitura por IA não está ligada');
  if (!navigator.onLine) throw new Error('sem internet');
  const imgs = pages.slice(0, 6).map(p => p.src.split(',')[1]);
  const pdfText = pages.filter(p => p.fromPdf).map(p => p.text).join('\n').slice(0, 20000);
  const prompt = (AI_PROMPT[kind] || AI_PROMPT.texto) + (pdfText ? `\n\nTexto exato extraído do arquivo PDF (use para conferir nomes e números):\n${pdfText}` : '');
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 90000);
  try {
    if (a.provider === 'gemini') {
      const model = a.model || 'gemini-flash-latest';
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': a.key },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, ...imgs.map(d => ({ inline_data: { mime_type: 'image/jpeg', data: d } }))] }], generationConfig: { responseMimeType: 'application/json' } })
      });
      const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'erro ' + r.status);
      return parseJsonLoose(((j.candidates || [])[0] || {}).content.parts.map(p => p.text || '').join(''));
    }
    if (a.provider === 'anthropic') {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': a.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: a.model || 'claude-haiku-5-5', max_tokens: 4000, messages: [{ role: 'user', content: [...imgs.map(d => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d } })), { type: 'text', text: prompt }] }] })
      });
      const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'erro ' + r.status);
      return parseJsonLoose((j.content || []).map(c => c.text || '').join(''));
    }
    throw new Error('escolha a empresa da IA em Ajustes');
  } catch (e) { if (e.name === 'AbortError') throw new Error('a IA demorou demais'); throw e; }
  finally { clearTimeout(tm); }
}
const asKey = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : '';
const asTime = t => { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); return m ? `${pad(m[1])}:${m[2]}` : ''; };
function fromAi(kind, j) {
  if (kind === 'receita') return { doctor: j.medico || '', crm: j.crm || '', specialty: j.especialidade || '', date: asKey(j.data), text: j.texto || '',
    meds: (j.remedios || []).map(r => {
      const d = String(r.dias || 'todos'), fr = { type: 'todos', days: [], every: 2, start: '', end: '' };
      if (d.startsWith('semana')) { fr.type = 'semana'; fr.days = (d.split(':')[1] || '').split(',').map(Number).filter(n => n >= 0 && n <= 6); }
      if (d.startsWith('intervalo')) { fr.type = 'intervalo'; fr.every = Number(d.split(':')[1]) || 2; fr.start = dateKey(); }
      if (r.duracao_dias) { const e = new Date(); e.setDate(e.getDate() + Number(r.duracao_dias) - 1); fr.end = dateKey(e); }
      const form = FORMS.some(f => f[0] === r.tipo) ? r.tipo : detectForm(`${r.nome} ${r.instrucoes}`);
      return { on: true, name: tidyName(r.nome || ''), generic: r.generico || '', dose: r.dose || '', form, perDose: Number(r.quantidade_por_vez) || 1,
        times: (r.horarios || []).map(asTime).filter(Boolean).sort(), freq: fr, withFood: r.com_comida || 'Tanto faz', purpose: r.para_que_serve || '', instr: r.instrucoes || '' };
    }).filter(m => m.name) };
  if (kind === 'consulta') return { type: j.tipo || 'Consulta', title: j.descricao || '', specialty: j.especialidade || '', doctor: j.medico || '', date: asKey(j.data), time: asTime(j.hora), location: j.local || '', prep: j.preparo || '', text: j.texto || '' };
  if (kind === 'nota') return { store: j.loja || '', date: asKey(j.data), total: j.total || null, text: j.texto || '',
    items: (j.itens || []).map(i => { const medId = matchMed(i.descricao); return { on: !!medId, desc: i.descricao || '', medId, boxes: Number(i.quantidade) || 1, perBox: Number(i.unidades_por_caixa) || null, price: Number(i.valor_total) || 0 }; }) };
  if (kind === 'farmacia') { const meds = (j.remedios || []).map(r => ({ medId: matchMed(r.nome), qty: Number(r.quantidade) || null, name: r.nome })).filter(x => x.medId);
    return { program: j.programa || '', place: j.local || '', date: asKey(j.proxima_retirada_data), time: asTime(j.proxima_retirada_hora), every: Number(j.intervalo_dias) || 30, text: j.texto || '',
      meds: liveMeds().map(m => { const f = meds.find(x => x.medId === m.id); return { medId: m.id, on: !!f, qty: f ? f.qty : null }; }) }; }
  return { kind: j.tipo || 'Outro', title: j.titulo || '', doctor: j.medico || '', date: asKey(j.data), text: j.texto || '' };
}

/* ---------- interpretar o texto (sem IA) ---------- */
const MONTHS = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
  jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
function findDates(text) {
  const t = norm(text), out = [];
  for (const m of t.matchAll(/\b(\d{1,2})\s*[\/.-]\s*(\d{1,2})\s*[\/.-]\s*(\d{2,4})\b/g)) {
    let d = +m[1], mo = +m[2], y = +m[3]; if (y < 100) y += 2000;
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y > 2000 && y < 2100) out.push({ key: `${y}-${pad(mo)}-${pad(d)}`, idx: m.index });
  }
  for (const m of t.matchAll(/\b(\d{1,2})\s*(?:de\s+)?(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\b\.?(?:\s*(?:de\s+)?(\d{4}))?/g)) {
    const mo = MONTHS[m[2]], d = +m[1]; let y = m[3] ? +m[3] : new Date().getFullYear();
    if (!m[3] && new Date(y, mo - 1, d) < new Date(Date.now() - 30 * 864e5)) y++;
    if (d >= 1 && d <= 31) out.push({ key: `${y}-${pad(mo)}-${pad(d)}`, idx: m.index });
  }
  return out.sort((a, b) => a.idx - b.idx);
}
function findTimes(text) {
  const out = [];
  for (const m of norm(text).matchAll(/\b([01]?\d|2[0-3])(?:\s*[:h]\s*([0-5]\d)|\s*(?:h|hs|horas)\b)/g)) out.push({ t: `${pad(m[1])}:${m[2] || '00'}`, idx: m.index });
  return out;
}
function pickDate(text, keys) {
  const ds = findDates(text); if (!ds.length) return null;
  const t = norm(text), k = keys ? [...t.matchAll(keys)].map(m => m.index) : [];
  if (k.length) { const after = ds.filter(d => d.idx >= k[0]); if (after.length) return after[0]; }
  const fut = ds.filter(d => d.key >= dateKey()); return fut.length ? fut[fut.length - 1] : ds[ds.length - 1];
}
const SPECS = [['cardiolog', 'Cardiologia'], ['endocrin', 'Endocrinologia'], ['clinic[oa] geral|clinica medica', 'Clínica Geral'], ['geriatr', 'Geriatria'], ['neurolog', 'Neurologia'],
  ['ortoped', 'Ortopedia'], ['oftalm', 'Oftalmologia'], ['dermatolog', 'Dermatologia'], ['ginecolog', 'Ginecologia'], ['urolog', 'Urologia'], ['psiquiatr', 'Psiquiatria'],
  ['pneumolog', 'Pneumologia'], ['reumatolog', 'Reumatologia'], ['nefrolog', 'Nefrologia'], ['gastro', 'Gastroenterologia'], ['otorrino', 'Otorrinolaringologia'],
  ['oncolog', 'Oncologia'], ['angiolog|vascular', 'Angiologia'], ['nutri', 'Nutrição'], ['fisioter', 'Fisioterapia'], ['odonto|dentista', 'Odontologia']];
const findSpecialty = text => { const t = norm(text); const s = SPECS.find(([re]) => new RegExp(re).test(t)); return s ? s[1] : ''; };
function findDoctor(text) { const m = String(text).match(/\b(Dr[a]?\.?[ \t]+[A-ZÁÉÍÓÚÂÊÔÃÕÇ][A-Za-zÀ-ú.]*(?:[ \t]+(?:d[aeo]s?[ \t]+)?[A-ZÁÉÍÓÚÂÊÔÃÕÇ][A-Za-zÀ-ú.]*){0,4})/); return m ? tidyName(m[1]).replace(/\s+(Cardiologia|Cl[ií]nica|Crm.*)$/i, '') : ''; }
function findCrm(text) { const m = String(text).match(/CRM\s*[-\/:]?\s*([A-Z]{2})?\s*[-\/:nº°.]*\s*(\d{3,7})/i); return m ? `CRM${m[1] ? '-' + m[1].toUpperCase() : ''} ${m[2]}` : ''; }
function tidyName(s) {
  s = String(s || '').replace(/\s+/g, ' ').replace(/\b(comprimidos?|compr?|cps?|cpr|c[áa]psulas?|caps)\b\.?/gi, '').replace(/\bc\s*\/\s*\d+\b/gi, '').replace(/[-–:,.;]+$/, '').trim();
  if (s === s.toUpperCase() && /[A-Z]/.test(s)) s = s.toLowerCase().replace(/(^|\s|-)([a-zà-ú])/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(De|Da|Do|Dos|Das|E)\b/g, w => w.toLowerCase());
  return s;
}
function detectForm(t) {
  t = norm(t);
  const rules = [['sublingual', /subling/], ['colirio', /colirio|nos olhos|no olho/], ['spray', /spray nasal|narina/], ['nebulizacao', /nebuliz/], ['inalador', /inala|bombinha|aeross|jatos?\b|puffs?/],
    ['insulina', /insulina|\bui\b/], ['injetavel', /injet|ampola|intramusc|subcut|\bim\b/], ['pomada', /pomada|creme|\bgel\b|passar na pele|aplicar no local/], ['adesivo', /adesivo|patch/],
    ['supositorio', /suposit/], ['efervescente', /eferves/], ['mastigavel', /mastig/], ['sache', /sache|envelope|\bpo\b/], ['cha', /\bcha\b|infusao/],
    ['gotas', /gotas?\b|\bgts?\b/], ['xarope', /xarope|solucao oral|suspensao|\bml\b/], ['capsula', /capsula|\bcaps\b/], ['comprimido', /comprimido|\bcp\b|\bcpr\b|\bcomp\b/]];
  const r = rules.find(([, re]) => re.test(t)); return r ? r[0] : 'comprimido';
}
function detectPerDose(t) {
  const m = norm(wordsToDigits(norm(t))).match(/(\d+(?:[.,]\d+)?|meio|meia)\s*(?:\(\w+\)\s*)?(comprimidos?|cp|cpr|cps|capsulas?|caps|gotas?|gts|ml|jatos?|puffs?|saches?|envelopes?|aplicac\w*|unidades?|ui|adesivos?|xicaras?|colher\w*)/);
  if (!m) return 1; return /^mei/.test(m[1]) ? 0.5 : Number(m[1].replace(',', '.')) || 1;
}
function freqToTimes(t) {
  const n = norm(wordsToDigits(norm(t)));
  const every = n.match(/de\s*(\d{1,2})\s*(?:\/|em)\s*\1\s*h/) || n.match(/a cada\s*(\d{1,2})\s*h/) || n.match(/(\d{1,2})\s*\/\s*\1\s*h/);
  if (every) { const h = +every[1]; if (h >= 4 && h <= 24) { const start = h === 6 ? 6 : 8, out = []; for (let x = start; out.length < Math.round(24 / h); x += h) out.push(`${pad(x % 24)}:00`); return [...new Set(out)].sort(); } }
  const times = findTimes(n).map(x => x.t); if (times.length) return [...new Set(times)].sort();
  const vz = n.match(/(\d)\s*(?:x|vez(?:es)?)\s*(?:ao|por|no|a)?\s*dia/);
  if (vz) return ({ 1: ['08:00'], 2: ['08:00', '20:00'], 3: ['08:00', '14:00', '20:00'], 4: ['08:00', '12:00', '16:00', '20:00'] })[vz[1]] || ['08:00'];
  const out = [];
  if (/jejum/.test(n)) out.push('07:00');
  if (/cafe da manha|pela manha|de manha|\bmanha\b/.test(n) && !/jejum/.test(n)) out.push('08:00');
  if (/almoco|meio[- ]dia/.test(n)) out.push('12:00');
  if (/a tarde|\btarde\b/.test(n)) out.push('15:00');
  if (/jantar/.test(n)) out.push('19:00');
  if (/a noite|\bnoite\b/.test(n) && !/jantar/.test(n)) out.push('21:00');
  if (/dormir|deitar/.test(n)) out.push('22:00');
  return out.length ? [...new Set(out)].sort() : ['08:00'];
}
function detectFreq(t) {
  const n = norm(wordsToDigits(norm(t))), f = { type: 'todos', days: [], every: 2, start: '', end: '' };
  const dias = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'].map((d, i) => new RegExp('\\b' + d).test(n) ? i : -1).filter(i => i >= 0);
  if (dias.length) { f.type = 'semana'; f.days = dias; }
  else if (/uma vez por semana|1 ?x por semana|semanal/.test(n)) { f.type = 'semana'; f.days = [new Date().getDay()]; }
  else if (/dias alternados|dia sim,? dia nao/.test(n)) { f.type = 'intervalo'; f.every = 2; f.start = dateKey(); }
  else { const m = n.match(/a cada\s*(\d{1,2})\s*dias/); if (m) { f.type = 'intervalo'; f.every = +m[1]; f.start = dateKey(); } }
  const d = n.match(/(?:por|durante)\s*(\d{1,3})\s*dias/); if (d) { const e = new Date(); e.setDate(e.getDate() + Number(d[1]) - 1); f.end = dateKey(e); }
  return f;
}
function detectFood(t) {
  const n = norm(t);
  const art = '(?:d?[oa]s? |o |a )?';
  if (/jejum/.test(n)) return 'Em jejum'; if (new RegExp('antes ' + art + '(refei|almoc|cafe|jantar)').test(n)) return 'Antes da refeição';
  if (/(junto|durante) (com )?(as |a )?(refei|almoc|jantar|cafe)/.test(n)) return 'Junto com a refeição';
  if (new RegExp('(apos|depois) ' + art + '(refei|almoc|cafe|jantar)').test(n)) return 'Depois da refeição';
  if (/dormir|deitar/.test(n)) return 'Antes de dormir'; return 'Tanto faz';
}
function medFromText(name, dose, instr) {
  return { on: true, name: tidyName(name), generic: '', dose, form: detectForm(`${name} ${dose} ${instr}`), perDose: detectPerDose(instr), times: freqToTimes(instr),
    freq: detectFreq(instr), withFood: detectFood(instr), purpose: '', instr: instr.trim() };
}
const DOSE_RE = /(\d+(?:[.,]\d+)?)\s*(mg\/ml|mg\/5?ml|mcg|µg|mg|g|ml|ui|%)(?![a-z])/i;
function parseReceita(lines) {
  const L = lines.map(s => String(s).trim()).filter(Boolean), text = L.join('\n');
  const o = { doctor: findDoctor(text), crm: findCrm(text), specialty: findSpecialty(text), date: (findDates(text).slice(-1)[0] || {}).key || '', meds: [], text };
  for (let i = 0; i < L.length; i++) {
    const ln = L[i]; if (/\bcrm\b|cpf|\brua\b|\bav\.|avenida|telefone|\btel\b|\bcep\b|paciente|endere/i.test(ln)) continue;
    const m = ln.match(DOSE_RE); if (!m) continue;
    let name = ln.slice(0, m.index).replace(/^\s*(\d{1,2}\s*[-.)º°]|\(\d+\))\s*/, '').replace(/^\s*uso\s+(oral|interno|externo|cont[ií]nuo)\s*[:-]?\s*/i, '').replace(/[-–:,]+\s*$/, '').trim();
    if (name.replace(/[^a-zà-ú]/gi, '').length < 3) { const prev = L[i - 1] || ''; if (prev && !DOSE_RE.test(prev) && !/^(uso|tomar)/i.test(prev)) name = prev.replace(/^\s*\d{1,2}\s*[-.)º°]\s*/, '').trim(); }
    if (name.replace(/[^a-zà-ú]/gi, '').length < 3 || /^(tomar|usar|aplicar|pingar|ingerir)\b/i.test(name)) continue;
    let instr = ln.slice(m.index + m[0].length), j = i + 1;
    while (j < L.length && j <= i + 3 && !DOSE_RE.test(L[j]) && !/^(dra?\.|crm|assinatura|carimbo|data\b)/i.test(L[j]) && !findDates(L[j]).length) instr += ' ' + L[j++];
    instr = instr.replace(/^[\s\-–:,.]+/, '').replace(/^\d+\s*(comp\w*|cp|cps|caps\w*|caixas?|cx|frascos?|fr|amp\w*)\.?\s*/i, '').replace(/\s+/g, ' ').replace(/\b(\d+)\s*(caixas?|cx|comprimidos?|frascos?)\s*$/i, '').trim();
    const med = medFromText(name, `${m[1].replace(',', '.')}${m[2].toLowerCase().replace('µg', 'mcg')}`, instr);
    if (!o.meds.some(x => norm(x.name) === norm(med.name) && x.dose === med.dose)) o.meds.push(med);
  }
  return o;
}
function parseConsulta(lines) {
  const text = lines.join('\n'), n = norm(text);
  const o = { type: 'Consulta', title: '', specialty: findSpecialty(text), doctor: findDoctor(text), date: '', time: '', location: '', prep: '', text };
  const d = pickDate(text, /agend|marcad|data d[ao] (consulta|exame|atendimento)|comparecer|dia d[ao]/g); if (d) o.date = d.key;
  const ts = findTimes(text); const t = d ? (ts.find(x => x.idx > d.idx) || ts[0]) : ts[0]; if (t) o.time = t.t;
  const ex = n.match(/ultrass\w*|ultrasson\w*|raio[ -]?x|tomografia|resson\w*|mamografia|densitometria|ecocardiogram\w*|eletrocardiogram\w*|holter|doppler|endoscopia|colonoscopia|cintilografia/);
  const lab = n.match(/hemograma|exames? de sangue|coleta|glicemia|urina|fezes|colesterol|laborat\w*/);
  const lbl = l => tidyName(String(l).replace(/^\s*(exames?|procedimento|servi[cç]o)\s*[:\-]\s*/i, '').trim());
  if (ex) { o.type = 'Exame de imagem'; o.title = lbl(lines.find(l => norm(l).includes(ex[0])) || ex[0]); }
  else if (lab) { o.type = 'Exame de laboratório'; o.title = lbl(lines.find(l => norm(l).includes(lab[0])) || 'Exame de laboratório'); }
  else if (/retorno/.test(n)) o.type = 'Retorno'; else if (/vacina/.test(n)) o.type = 'Vacina';
  if (!o.title) o.title = `${o.type}${o.specialty ? ' de ' + o.specialty : ''}${o.doctor ? ' com ' + o.doctor : ''}`;
  let li = lines.findIndex(l => /^\s*(local|endere[cç]o|onde)\s*[:\-]/i.test(l));
  if (li < 0) li = lines.findIndex(l => /\b(rua|r\.|av\.?|avenida|rodovia|estrada|pra[cç]a)\b/i.test(l));
  if (li < 0) li = lines.findIndex(l => /\b(cl[ií]nica|hospital|laborat[oó]rio|centro m[eé]dico|ubs|unidade|policl[ií]nica|consult[oó]rio)\b/i.test(l) && !/agendamento|comprovante/i.test(l));
  if (li >= 0) o.location = [lines[li], /\b(rua|av\.?|avenida|\d{2,})\b|bairro/i.test(lines[li + 1] || '') && !/preparo|jejum/i.test(lines[li + 1] || '') ? lines[li + 1] : ''].filter(Boolean).join(' — ').replace(/^\s*(local|endere[cç]o|onde)\s*[:\-]\s*/i, '').trim();
  o.prep = lines.filter(l => /jejum|preparo|levar|trazer|chegar com|anteced[eê]ncia|bexiga cheia|suspender|n[aã]o (comer|beber)/i.test(l)).join(' ').replace(/^\s*preparo\s*[:\-]\s*/i, '').trim();
  const ped = /solicito|solicita[cç][aã]o de exames?|pedido de exames?|requisi[cç][aã]o/i.test(text);
  if (ped) {
    const EX = /\b(?:hemograma|glicemia|glicose|hemoglobina glicada|colesterol|hdl|ldl|triglicer|creatinina|ureia|tsh|t4|tgo|tgp|potassio|sodio|acido urico|urina|eas|fezes|psa|vitamina [a-z0-9]+|ferritina|pcr|ultrass\w*|raio[ -]?x|tomografia|resson\w*|mamografia|densitometria|ecocardiogram\w*|eletrocardiogram\w*|holter|mapa|doppler|endoscopia|colonoscopia)\b/;
    const names = [...new Set(lines.filter(l => EX.test(norm(l))).map(l => tidyName(l.replace(/^\s*[-•*\d.)]+\s*/, '').replace(/^(solicito|exames?)\s*[:\-]?\s*/i, '').trim())).filter(Boolean))].slice(0, 12);
    if (names.length) { o.title = names.join(', ').slice(0, 140); if (!ex && !lab) o.type = 'Exame de laboratório'; }
    if (!/agend|marcad|comparecer/i.test(text)) { o.date = ''; o.time = ''; if (!/^\s*(local|endere[cç]o|onde)\s*[:\-]/im.test(text)) o.location = ''; }
    o.prep = lines.filter(l => !EX.test(norm(l)) && /jejum|preparo|levar|trazer|bexiga cheia|suspender/i.test(l)).join(' ').replace(/^\s*preparo\s*[:\-]\s*/i, '').trim();
  }
  return o;
}
function matchMed(desc) {
  const d = norm(desc); if (!d) return '';
  const m = liveMeds().find(x => [x.name, x.generic].filter(Boolean).some(nm => norm(nm).split(/[^a-z0-9]+/).filter(w => w.length >= 4).some(w => d.includes(w))));
  return m ? m.id : '';
}
function parseNota(lines) {
  const L = lines.map(s => String(s).trim()).filter(Boolean), text = L.join('\n');
  const o = { store: tidyName(L.slice(0, 5).find(l => /[a-z]{3}/i.test(l) && !/cnpj|cpf|\bie\b|inscri|cupom|nota|extrato|danfe|\bsat\b|documento/i.test(l)) || ''), date: (findDates(text)[0] || {}).key || '', items: [], total: null, text };
  const MONEY = /(\d{1,4}(?:\.\d{3})*,\d{2})/g;
  for (let i = 0; i < L.length; i++) {
    const ln = L[i], ms = [...ln.matchAll(MONEY)];
    if (/\btotal\b|valor a pagar|total a pagar/i.test(ln) && ms.length) { o.total = parseMoney(ms[ms.length - 1][1]); continue; }
    if (!ms.length || /subtotal|desconto|troco|pago|cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro|\bpix\b|tributo|imposto|lei\s*12|aproximad|\bcpf\b|cnpj|acr[eé]scimo/i.test(ln)) continue;
    let desc = ln.slice(0, ms[0].index).replace(/^\s*\d{1,3}\s+/, '').replace(/\b\d{8,14}\b/g, '').replace(/\s+\d+(?:,\d+)?\s*(un|und|unid|cx|pc)\s*x?\s*$/i, '').replace(/\s{2,}/g, ' ').trim();
    if (desc.replace(/[^a-z]/gi, '').length < 3) { const prev = L[i - 1] || ''; if (!/\d+,\d{2}/.test(prev)) desc = prev.replace(/^\s*\d{1,3}\s+/, '').replace(/\b\d{8,14}\b/g, '').trim(); }
    if (desc.replace(/[^a-z]/gi, '').length < 3) continue;
    const q = ln.match(/(\d+(?:,\d+)?)\s*(?:un|und|unid|cx|pc)\b/i), pb = desc.match(/c\s*\/\s*(\d+)|(\d+)\s*(?:comp|cpr|cps|caps|cp|cap|drg|cpr)\b/i);
    const medId = matchMed(desc);
    o.items.push({ on: !!medId, desc: tidyName(desc), medId, boxes: q ? Number(q[1].replace(',', '.')) : 1, perBox: pb ? Number(pb[1] || pb[2]) : null, price: parseMoney(ms[ms.length - 1][1]) || 0 });
  }
  return o;
}
function parseFarmacia(lines) {
  const text = lines.join('\n'), n = norm(text);
  const o = { program: /farmacia popular|aqui tem farmacia/.test(n) ? 'Farmácia Popular' : /farmacia cidada/.test(n) ? 'Farmácia Cidadã' : /\bubs\b|unidade basica|posto de saude/.test(n) ? 'Posto de saúde / UBS' : '',
    place: '', date: '', time: '', every: 30, meds: [], text };
  const d = pickDate(text, /proxim|retorno|nova retirada|agendad|retirar (em|a partir)|data prevista|pr[oó]xima dispensa/g); if (d) o.date = d.key;
  const ts = findTimes(text); const t = d ? (ts.find(x => x.idx > d.idx) || null) : null; if (t) o.time = t.t;
  const ev = n.match(/(?:a cada|intervalo de|retornar em|retorno em|de)\s*(\d{2,3})\s*(?:em \d+\s*)?dias/);
  const all = findDates(text).map(x => x.key).sort();
  if (ev && +ev[1] >= 7 && +ev[1] <= 120) o.every = +ev[1];
  else if (d && all.length >= 2) { const diff = Math.round((parseLocal(d.key) - parseLocal(all.filter(k => k < d.key).pop() || d.key)) / 864e5); if (diff >= 7 && diff <= 120) o.every = diff; }
  const pl = lines.find(l => /farm[aá]cia|drogaria|\bubs\b|unidade|\brua\b|\bav\.|avenida/i.test(l) && !/^\s*(farm[aá]cia (popular|cidad[aã]))\s*$/i.test(l)); if (pl) o.place = pl.trim();
  o.meds = liveMeds().map(m => {
    const words = [m.name, m.generic].filter(Boolean).flatMap(x => norm(x).split(/[^a-z0-9]+/)).filter(w => w.length >= 4);
    const line = lines.find(l => words.some(w => norm(l).includes(w)));
    const q = line && norm(line).match(/(\d{1,3})\s*(comp|cp|un|und|caps|cps|cx|fr)/);
    return { medId: m.id, on: !!line, qty: q ? +q[1] : (m.pickup && m.pickup.qty) || null };
  });
  return o;
}
function parseOffline(kind, pages) {
  const lines = pages.flatMap(p => (p.lines || []).map(l => l.t));
  if (kind === 'receita') return parseReceita(lines);
  if (kind === 'consulta') return parseConsulta(lines);
  if (kind === 'nota') return parseNota(lines);
  if (kind === 'farmacia') return parseFarmacia(lines);
  const text = lines.join('\n'); return { kind: /receita|uso oral/i.test(text) ? 'Receita' : /laudo/i.test(text) ? 'Laudo' : /resultado/i.test(text) ? 'Resultado de exame' : /solicita|pedido/i.test(text) ? 'Pedido de exame' : /atestado/i.test(text) ? 'Atestado' : 'Outro',
    title: (lines.find(l => l.replace(/[^a-z]/gi, '').length > 6) || '').slice(0, 60), doctor: findDoctor(text), date: (findDates(text)[0] || {}).key || '', text };
}
const useful = (k, d) => k === 'receita' ? d.meds.length > 0 : k === 'consulta' ? !!d.date : k === 'nota' ? d.items.length > 0 : k === 'farmacia' ? !!d.date : !!d.text;

/* ---------- fluxo ---------- */
async function scanKind(kind) {
  closeModal('mScan');
  try { localStorage.setItem('am_scan_kind', kind); } catch (e) {}
  const pages = await capturePages({ multi: true });
  if (!pages.length) return;
  await processScan(kind, pages);
}
async function processScan(kind, pages) {
  SCAN = { kind, pages, data: null, source: 'celular', note: '', guessed: false };
  scanProgress('Lendo o texto...', 0.15);
  const okOcr = await ocrPages(pages, i => scanProgress(`Lendo a página ${i + 1} de ${pages.length}...`, 0.2 + 0.6 * i / pages.length));
  const hasText = pages.some(p => p.lines && p.lines.length);
  if (kind === 'auto') { kind = SCAN.kind = hasText ? classifyDoc(pages.map(p => p.text || (p.lines || []).map(l => l.t).join('\n')).join('\n')) : 'outro'; SCAN.guessed = hasText; }
  try { localStorage.setItem('am_scan_kind', kind); } catch (e) {}
  SCAN.data = parseOffline(kind, pages);
  if (!okOcr && !hasText) SCAN.note = 'Neste aparelho o texto de fotos não é lido sozinho (só no app Android).';
  if (aiReady() && ((cfg().ai || {}).auto || !useful(kind, SCAN.data))) await runAi(true);
  renderReview();
}
async function runAi(silent) {
  scanProgress('Lendo com a IA...', 0.85);
  try { SCAN.data = fromAi(SCAN.kind, await aiExtract(SCAN.kind, SCAN.pages)); SCAN.source = 'ia'; SCAN.note = '';
    if (SCAN.data.text && !SCAN.pages.some(p => p.lines && p.lines.length)) SCAN.pages[0].lines = SCAN.data.text.split(/\n+/).filter(Boolean).map(t => ({ t, x: 0, y: 0, w: 0, h: 0 }));
  } catch (e) { SCAN.note = 'A IA não conseguiu ler: ' + e.message; if (!silent) toast('⚠️ ' + SCAN.note); }
}

/* ---------- telas de conferência ---------- */
const fld = (label, k, v, type = 'text', extra = '') => `<div class="fg"><label>${label}</label><input class="fc" data-k="${k}" type="${type}" value="${esc(v ?? '')}" ${extra}></div>`;
const sel = (label, k, opts, v) => `<div class="fg"><label>${label}</label><select class="fc" data-k="${k}">${opts.map(o => { const [val, txt] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(txt)}</option>`; }).join('')}</select></div>`;
const chk = (k, v, txt) => `<label class="check"><input type="checkbox" data-k="${k}" ${v ? 'checked' : ''}> ${txt}</label>`;
const medOpts = () => [['', '— não é remédio da lista —'], ...liveMeds().map(m => [m.id, `${m.name} ${m.dose}`])];
function freqStr(f) { return f.type === 'semana' ? 'semana:' + f.days.join(',') : f.type === 'intervalo' ? 'intervalo:' + f.every : 'todos'; }
function renderReview() {
  const { kind, pages, data, source, note } = SCAN, K = SCAN_KINDS[kind];
  $('#scT').textContent = `${K[0]} ${K[1]}`;
  if (kind === 'outro' && !SCAN.guessed) { closeModal('mScan'); openDocForm(pages, { kind: data.kind, title: data.title, doctor: data.doctor, date: data.date }); return; }
  let h = `<div class="fg" style="margin-bottom:8px"><label>${SCAN.guessed ? '🔍 Identifiquei como (pode trocar):' : 'Tipo de papel'}</label><select class="fc" id="scKindSel">${Object.entries(SCAN_KINDS).filter(([k]) => k !== 'auto').map(([k, v]) => `<option value="${k}" ${k === kind ? 'selected' : ''}>${v[0]} ${v[1]}</option>`).join('')}</select></div>
    <div class="small muted" style="margin-bottom:6px">📄 ${pages.pdfOrig ? 'O PDF original fica guardado' : 'Vai ser guardado como PDF'}, com o texto pesquisável${cfg().savePdf !== false && NATIVE ? ', e uma cópia vai para a pasta Documentos/AgendaMedica do celular' : ''}.</div>`;
  if (kind === 'outro') { h += `<div class="acts" style="flex-direction:column"><button class="btn btn-ok" data-act="scanAsDoc">📄 Continuar e guardar o documento</button></div>`; $('#scBody').innerHTML = h; if (!$('#mScan').classList.contains('open')) openModal('mScan'); return; }
  h += `<div class="row" style="gap:6px;margin-bottom:8px">${pages.map(p => `<img class="thumb" src="${p.src}" alt="página">`).join('')}</div>
    <div class="banner ${useful(kind, data) ? 'b-info' : 'b-warn'}">${useful(kind, data) ? `✅ ${source === 'ia' ? 'Lido com a IA' : pages.some(p => p.fromPdf) ? 'Lido direto do arquivo PDF' : 'Lido no celular'}. <b>Confira cada campo</b> antes de salvar.` : `⚠️ Não consegui achar as informações automaticamente.${note ? ' ' + esc(note) : ''} Preencha abaixo.`}</div>`;
  if (source !== 'ia') h += aiReady() ? `<button class="btn btn-2 btn-wide" data-act="scanAi" style="margin-bottom:10px">🤖 Ler de novo com IA (melhor para letra à mão)</button>`
    : `<div class="hint" style="margin-bottom:10px">💡 Receita escrita à mão? Ligue a leitura com IA em ⚙️ Ajustes → “🤖 Leitura com IA”.</div>`;
  if (kind === 'receita') {
    h += `<fieldset><legend>👨‍⚕️ Médico</legend>${fld('Médico', 'doctor', data.doctor)}<div class="grid2">${fld('CRM', 'crm', data.crm)}${fld('Especialidade', 'specialty', data.specialty, 'text', 'list="dlSpec"')}</div>${fld('Data da receita', 'date', data.date, 'date')}</fieldset>`;
    if (!data.meds.length) data.meds.push({ on: true, name: '', generic: '', dose: '', form: 'comprimido', perDose: 1, times: ['08:00'], freq: { type: 'todos', days: [] }, withFood: 'Tanto faz', purpose: '', instr: '' });
    h += data.meds.map((m, i) => { const ex = liveMeds().find(x => norm(x.name) === norm(m.name));
      return `<div class="scan-item ${m.on ? '' : 'off'}">${chk(`meds.${i}.on`, m.on, `<b>Remédio ${i + 1}</b>${ex ? ' <span class="tag tag-warn">já cadastrado: vai atualizar</span>' : ''}`)}
      ${fld('Nome (como está na receita)', `meds.${i}.name`, m.name)}${fld('Genérico / fórmula', `meds.${i}.generic`, m.generic, 'text', 'list="dlGeneric"')}
      <div class="grid2">${fld('Dose', `meds.${i}.dose`, m.dose)}${sel('Tipo', `meds.${i}.form`, FORMS.map(f => [f[0], f[3] + ' ' + f[1]]), m.form)}</div>
      <div class="grid2">${fld('Quantidade por vez', `meds.${i}.perDose`, m.perDose, 'number', 'step="0.1"')}${fld('Horários (separe por vírgula)', `meds.${i}.times`, (m.times || []).join(', '))}</div>
      <div class="grid2">${sel('Dias', `meds.${i}.freq`, [['todos', 'Todos os dias'], ['intervalo:2', 'Dia sim, dia não'], ...(m.freq && m.freq.type === 'semana' ? [[freqStr(m.freq), 'Dias: ' + m.freq.days.map(d => WD[d]).join(', ')]] : []), ...(m.freq && m.freq.type === 'intervalo' && Number(m.freq.every) !== 2 ? [[freqStr(m.freq), `A cada ${m.freq.every} dias`]] : []), ['semana:' + new Date().getDay(), '1 vez por semana (' + WDL[new Date().getDay()] + ')']], freqStr(m.freq || {}))}
      ${sel('Com a comida', `meds.${i}.withFood`, ['Tanto faz', 'Em jejum', 'Antes da refeição', 'Junto com a refeição', 'Depois da refeição', 'Antes de dormir'], m.withFood)}</div>
      ${fld('Termina em (vazio = contínuo)', `meds.${i}.end`, (m.freq || {}).end || '', 'date')}
      ${fld('Para que serve', `meds.${i}.purpose`, m.purpose)}${fld('Como está escrito na receita', `meds.${i}.instr`, m.instr)}</div>`; }).join('');
    h += `<button class="btn btn-2 btn-sm" data-act="scanAddMed" style="margin-bottom:10px">➕ Outro remédio</button>
      <div class="acts" style="flex-direction:column"><button class="btn btn-ok" data-act="scanSave">✅ Cadastrar e guardar a receita</button><button class="btn btn-2" data-act="scanOnlyDoc">📄 Só guardar a receita (sem cadastrar)</button></div>`;
  }
  if (kind === 'consulta') {
    h += sel('Tipo', 'type', ['Consulta', 'Retorno', 'Exame de laboratório', 'Exame de imagem', 'Vacina', 'Outro'], data.type) + fld('O que é', 'title', data.title) +
      `<div class="grid2">${fld('Data', 'date', data.date, 'date')}${fld('Hora', 'time', data.time || '08:00', 'time')}</div>` +
      fld('Especialidade', 'specialty', data.specialty, 'text', 'list="dlSpec"') + fld('Médico', 'doctor', data.doctor, 'text', 'list="dlDoc"') + fld('Local / endereço', 'location', data.location) + fld('Preparo', 'prep', data.prep) +
      `<div class="acts" style="flex-direction:column"><button class="btn btn-ok" data-act="scanSave">📅 Salvar na agenda</button><button class="btn btn-2" data-act="scanOnlyDoc">📄 Só guardar o papel</button></div>`;
  }
  if (kind === 'nota') {
    h += `<div class="grid2">${fld('Farmácia / loja', 'store', data.store, 'text', 'list="dlStore"')}${fld('Data', 'date', data.date || dateKey(), 'date')}</div>`;
    if (!data.items.length) data.items.push({ on: true, desc: '', medId: '', boxes: 1, perBox: null, price: 0 });
    h += data.items.map((it, i) => `<div class="scan-item ${it.on ? '' : 'off'}">${chk(`items.${i}.on`, it.on, `<b>${esc(it.desc || 'Item ' + (i + 1))}</b>`)}
      ${sel('É qual remédio?', `items.${i}.medId`, medOpts(), it.medId)}
      <div class="grid2">${fld('Caixas', `items.${i}.boxes`, it.boxes, 'number')}${fld('Quantos em cada caixa', `items.${i}.perBox`, it.perBox ?? '', 'number', 'step="any"')}</div>
      ${fld('Valor pago (R$)', `items.${i}.price`, String(it.price ?? '').replace('.', ','), 'text', 'inputmode="decimal"')}</div>`).join('');
    h += `${data.total ? `<div class="small muted" style="margin-bottom:8px">Total da nota: ${money(data.total)}</div>` : ''}
      <div class="acts" style="flex-direction:column"><button class="btn btn-ok" data-act="scanSave">💾 Registrar compras e somar ao estoque</button><button class="btn btn-2" data-act="scanOnlyDoc">📄 Só guardar a nota</button></div>`;
  }
  if (kind === 'farmacia') {
    h += sel('Programa', 'program', ['Farmácia Popular', 'Farmácia Cidadã', 'Posto de saúde / UBS', 'Outro programa'], data.program || 'Farmácia Cidadã') + fld('Onde retira', 'place', data.place) +
      `<div class="grid2">${fld('Próxima retirada', 'date', data.date, 'date')}${fld('Hora', 'time', data.time || '08:00', 'time')}</div>` + fld('Repetir a cada (dias)', 'every', data.every || 30, 'number') +
      `<div style="font-weight:800;margin:6px 0">Quais remédios retira lá?</div>` +
      (data.meds.length ? data.meds.map((x, i) => { const m = state.meds.find(y => y.id === x.medId); return `<div class="scan-item ${x.on ? '' : 'off'}">${chk(`meds.${i}.on`, x.on, `<b>${esc(m.name)} ${esc(m.dose)}</b>`)}${fld(`Quantidade a cada retirada (${unitOf(m)})`, `meds.${i}.qty`, x.qty ?? '', 'number', 'step="any"')}</div>`; }).join('') : '<div class="muted">Cadastre os remédios primeiro.</div>') +
      `<div class="acts" style="flex-direction:column"><button class="btn btn-ok" data-act="scanSave">📅 Agendar as retiradas</button><button class="btn btn-2" data-act="scanOnlyDoc">📄 Só guardar o comprovante</button></div>`;
  }
  $('#scBody').innerHTML = h; $('#mScan .box').scrollTop = 0;
  if (!$('#mScan').classList.contains('open')) openModal('mScan');
}
function collectReview() {
  const d = SCAN.data;
  document.querySelectorAll('#scBody [data-k]').forEach(el => {
    const path = el.dataset.k.split('.'); let o = d; while (path.length > 1) { const k = path.shift(); o = o[k]; }
    o[path[0]] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return d;
}
async function saveScanDoc(kind, meta) {
  const names = { receita: 'Receita', consulta: 'Marcação de consulta', nota: 'Nota fiscal', farmacia: 'Comprovante de farmácia' };
  return createDoc(SCAN.pages, { kind: names[kind] || 'Outro', ...meta });
}
async function scanSave(onlyDoc) {
  const kind = SCAN.kind, d = collectReview(), now = new Date().toISOString();
  if (onlyDoc) {
    const doc = await saveScanDoc(kind, { title: kind === 'nota' ? `Nota ${d.store || ''}`.trim() : kind === 'consulta' ? d.title : kind === 'receita' ? `Receita ${d.doctor || ''}`.trim() : 'Comprovante', doctor: d.doctor, date: d.date });
    closeModal('mScan'); render(); speak('Documento guardado.'); return doc;
  }
  if (kind === 'receita') {
    const sel = d.meds.filter(m => m.on && String(m.name).trim()); if (!sel.length) { alert('Marque pelo menos um remédio, ou toque em “Só guardar”.'); return; }
    const done = [];
    for (const r of sel) {
      const times = String(r.times).split(/[,;\s]+/).map(asTime).filter(Boolean).sort(); const [ft, fv] = String(r.freq || 'todos').split(':');
      const freq = { type: ft, days: ft === 'semana' ? fv.split(',').map(Number) : [], every: ft === 'intervalo' ? Number(fv) || 2 : null, start: ft === 'intervalo' ? dateKey() : '', end: r.end || '' };
      let m = liveMeds().find(x => norm(x.name) === norm(r.name));
      const fields = { name: r.name.trim(), generic: r.generic, dose: r.dose, form: r.form, route: formOf({ form: r.form })[4], perDose: num(r.perDose) || 1, times: times.length ? times : ['08:00'], freq,
        withFood: r.withFood, purpose: r.purpose, instr: r.instr, specialty: d.specialty || (m && m.specialty) || '', doctor: d.doctor || (m && m.doctor) || '', crm: d.crm || (m && m.crm) || '', updatedAt: now, sample: false };
      if (m) Object.assign(m, fields); else { m = { id: uid('m'), createdAt: now, active: true, purchases: [], stockCount: null, ...fields }; state.meds.push(m); }
      enqueue('med', m); done.push(m);
    }
    await saveScanDoc(kind, { title: `Receita ${d.doctor || ''} — ${done.map(m => m.name).join(', ')}`.slice(0, 80), doctor: d.doctor, specialty: d.specialty, date: d.date || dateKey(), medId: done[0].id });
    save(); render(); closeModal('mScan');
    speak(`Pronto! Cadastrei ${done.length} remédio${done.length > 1 ? 's' : ''}: ${done.map(m => `${m.name}, ${m.dose}, às ${m.times.map(sayTime).join(' e ')}`).join('; ')}. Confira se está tudo certo.`);
  }
  if (kind === 'consulta') {
    if (!d.date) { alert('Informe a data em que foi marcado. Se ainda não marcou (é só o pedido do médico), toque em “📄 Só guardar o papel” e cadastre na agenda quando tiver a data.'); return; }
    const a = { id: uid('a'), type: d.type, title: d.title || d.type, specialty: d.specialty, doctor: d.doctor, date: `${d.date}T${asTime(d.time) || '08:00'}`, location: d.location, prep: d.prep, status: 'Agendada', updatedAt: now, sample: false };
    state.appts.push(a); enqueue('appt', a);
    await saveScanDoc(kind, { title: a.title, doctor: a.doctor, specialty: a.specialty, date: dateKey() });
    save(); render(); closeModal('mScan');
    autoNotify(`📅 *${a.type} marcada*\n👤 ${cfg().patientName}\n🩺 ${a.title}\n🕐 ${fmtDT(parseLocal(a.date))}${a.location ? '\n📍 ' + a.location : ''}${a.prep ? '\n⚠️ Preparo: ' + a.prep : ''}`, 'normal', 'appt');
    speak(`${a.type} marcada para ${longDate(parseLocal(a.date))}, às ${sayTime(hm(parseLocal(a.date)))}. ${a.prep ? 'Preparo: ' + a.prep : ''}`);
  }
  if (kind === 'nota') {
    const items = d.items.filter(i => i.on && i.medId); if (!items.length) { alert('Escolha qual remédio é cada item, ou toque em “Só guardar a nota”.'); return; }
    const doc = await saveScanDoc(kind, { title: `Nota ${d.store || ''} ${fmtD(d.date || dateKey())}`.trim(), date: d.date || dateKey() });
    const at = d.date && d.date !== dateKey() ? parseLocal(d.date + 'T12:00').toISOString() : now; let total = 0;
    for (const it of items) {
      const m = state.meds.find(x => x.id === it.medId); if (!m) continue;
      const boxes = num(it.boxes) || 1, perBox = num(it.perBox) || m.lastPerBox || 1, price = parseMoney(it.price) || 0; total += price;
      addPurchase(m, { at, qty: boxes * perBox, boxes, perBox, price, store: d.store, origin: 'Compra', docId: doc.id });
    }
    save(); render(); closeModal('mScan'); speak(`Compras registradas: ${items.length} remédio${items.length > 1 ? 's' : ''}, total de ${money(total)}.`);
  }
  if (kind === 'farmacia') {
    if (!d.date) { alert('Informe a data da próxima retirada.'); return; }
    const ms = d.meds.filter(x => x.on); if (!ms.length) { alert('Marque os remédios que retira.'); return; }
    await saveScanDoc(kind, { title: `${d.program} — ${fmtD(d.date)}`, date: dateKey() });
    for (const x of ms) {
      const m = state.meds.find(y => y.id === x.medId); if (!m) continue;
      m.pickup = { program: d.program, place: d.place, next: `${d.date}T${asTime(d.time) || '08:00'}`, every: num(d.every) || 30, qty: num(x.qty) };
      m.updatedAt = now; syncPickupAppt(m); enqueue('med', m);
    }
    save(); render(); closeModal('mScan'); speak(`Retirada agendada na ${d.program}, ${longDate(parseLocal(d.date))}. Vou lembrar na véspera.`);
  }
}

Object.assign(ACT, {
  scanMenu: () => {
    $('#scT').textContent = '📷 O que você vai fotografar?';
    $('#scBody').innerHTML = `<button class="opt" data-act="scanAttach" style="border-color:var(--ok,#2e7d32)"><b>📎 Anexar um PDF ou foto que já está no celular</b>Ex.: resultado de exame do laboratório, receita digital, PDF recebido no WhatsApp ou e-mail. O app descobre o tipo sozinho.</button>` + Object.entries(SCAN_KINDS).map(([k, v]) => `<button class="opt" data-act="scanKind" data-id="${k}"><b>${v[0]} ${v[1]}</b>${v[2]}</button>`).join('') +
      `<div class="hint">${NATIVE ? 'Dica: boa luz, papel esticado e sem sombra. Dá para fotografar várias páginas.' : 'No navegador, as fotos são guardadas, mas o texto só é lido no app Android ou com a leitura por IA.'}</div>`;
    openModal('mScan');
  },
  scanKind: k => { closeModal('mMed'); scanKind(k); },
  scanAi: async () => { collectReview(); await runAi(false); renderReview(); },
  scanAddMed: () => { collectReview(); SCAN.data.meds.push({ on: true, name: '', generic: '', dose: '', form: 'comprimido', perDose: 1, times: ['08:00'], freq: { type: 'todos', days: [] }, withFood: 'Tanto faz', purpose: '', instr: '' }); renderReview(); },
  scanSave: () => scanSave(false), scanOnlyDoc: () => scanSave(true),
  scanAsDoc: () => { const d = SCAN.data; closeModal('mScan'); openDocForm(SCAN.pages, { kind: d.kind, title: d.title, doctor: d.doctor, date: d.date }); },
  scanAttach: async () => { closeModal('mScan'); try { localStorage.setItem('am_scan_kind', 'auto'); } catch (e) {} const pages = await pickFiles(true); if (pages.length) await processScan('auto', pages); else closeModal('mScan'); }
});
document.addEventListener('change', e => {
  if (e.target.id !== 'scKindSel' || !SCAN) return;
  SCAN.kind = e.target.value; SCAN.guessed = true; SCAN.source = 'celular';
  SCAN.data = parseOffline(SCAN.kind, SCAN.pages); renderReview();
});
document.addEventListener('change', e => { if (e.target.matches('#scBody [data-k$=".on"]')) e.target.closest('.scan-item').classList.toggle('off', !e.target.checked); });

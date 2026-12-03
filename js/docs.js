/* =====================================================================
   Documentos: várias páginas, leitura em voz (tudo, uma linha, uma parte
   escolhida com o dedo ou linhas marcadas) e PDF.
   ===================================================================== */
let viewer = { docId: null, medId: null, page: 0, zoom: 1, marking: null, sel: new Set(), generated: false };
let pendingDoc = null; // { pages: [...], preset: {...} } aguardando o formulário

const curDoc = () => state.docs.find(d => d.id === viewer.docId);
const curLines = () => { const d = curDoc(), pg = d && (d.pages || [])[viewer.page]; return (pg && pg.lines) || []; };
const docText = d => (d.pages || []).map((p, i) => ((p.lines || []).map(l => l.t).join('\n'))).filter(Boolean).join('\n\n');
async function pageSrc(pg) { return pg && pg.imageId ? await IDB.get(pg.imageId).catch(() => null) : (pg && pg.src) || null; }

/* ---------- fala longa (documentos inteiros) ---------- */
let readToken = 0;
async function speakLong(text) {
  const t = String(text || '').trim(); if (!t) return;
  feedback('🔊 ' + (t.length > 160 ? t.slice(0, 160) + '…' : t));
  const my = ++readToken;
  if (NATIVE && plug('TextToSpeech')) {
    const tts = plug('TextToSpeech'); await tts.stop().catch(() => {});
    const parts = t.match(/[\s\S]{1,1500}(?=\s|$)/g) || [t];
    for (const p of parts) { if (my !== readToken) return; try { await tts.speak({ text: p, lang: 'pt-BR', rate: 0.9, pitch: 1, volume: 1 }); } catch (e) { return; } }
    return;
  }
  speak(t, false);
}
function stopReading() { readToken++; if (NATIVE && plug('TextToSpeech')) plug('TextToSpeech').stop().catch(() => {}); else if ('speechSynthesis' in window) speechSynthesis.cancel(); }

/* ---------- visualizador ---------- */
async function openViewer({ docId, medId, page = 0 }) {
  const doc = docId ? state.docs.find(d => d.id === docId) : null, med = state.meds.find(m => m.id === (medId || (doc && doc.medId)));
  if (!doc && !med) return;
  viewer = { docId: doc ? doc.id : null, medId: med ? med.id : null, page, zoom: 1, marking: null, sel: new Set(), generated: false };
  $('#vwT').textContent = doc ? `${doc.kind}: ${doc.title}` : `Receita: ${med.name} ${med.dose}`;
  $('#vwSub').textContent = [doc ? doc.specialty : med.specialty, doc ? doc.doctor : med.doctor, doc && doc.date ? fmtD(doc.date) : ''].filter(Boolean).join(' • ');
  $('#vwDel').style.display = $('#vwAddPage').style.display = doc ? '' : 'none';
  $('#vwTextBox').style.display = 'none'; $('#vwPort').classList.remove('marking');
  $('#vwReadPart').textContent = '✋ Ler uma parte'; $('#vwMark').textContent = '🖍️ Marcar posologia';
  openModal('mView'); await showPage();
}
async function showPage() {
  const doc = curDoc(), med = state.meds.find(m => m.id === viewer.medId), pages = doc ? (doc.pages || []) : [];
  let src = null, box = null;
  if (doc && pages.length) { src = await pageSrc(pages[viewer.page]); box = viewer.page === 0 ? doc.box : null; }
  viewer.generated = false;
  if (!doc && med) { const g = recipeSVG(med); src = g.src; box = g.box; viewer.generated = true; }
  $('#vwImg').src = src || 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#f1f5f9"/><text x="300" y="150" font-size="22" text-anchor="middle" font-family="Arial" fill="#475569">📷 Foto guardada em outro celular</text></svg>');
  $('#vwPaper').style.width = '100%'; viewer.zoom = 1;
  $('#vwNav').style.display = pages.length > 1 ? '' : 'none';
  $('#vwPageLbl').textContent = `Página ${viewer.page + 1} de ${pages.length}`;
  setBox(box); renderLineBoxes();
  const lines = curLines();
  $('#vwMark').style.display = doc && src ? '' : 'none';
  $('#vwOcr').style.display = doc && src && !lines.length ? '' : 'none';
  $('#vwReadPart').style.display = lines.some(l => l.w) ? '' : 'none';
  $('#vwHint').textContent = viewer.generated ? 'Cópia gerada pelo app a partir do cadastro (não substitui a receita).'
    : !src ? 'A foto deste documento ficou no celular onde foi tirada. O texto reconhecido pode ser lido aqui.'
    : lines.length ? 'Toque numa linha para ouvir. Ou toque em “✋ Ler uma parte” e passe o dedo sobre o trecho.'
    : 'Toque em “🔎 Reconhecer texto” para o app conseguir ler este documento em voz alta.';
  if ($('#vwTextBox').style.display !== 'none') renderTextBox();
}
function setBox(b) { const h = $('#vwHl'); if (!b) { h.style.display = 'none'; return; } Object.assign(h.style, { display: 'block', top: b.top + '%', left: b.left + '%', width: b.width + '%', height: b.height + '%' }); }
function renderLineBoxes() {
  $('#vwLines').innerHTML = curLines().map((l, i) => l.w ? `<div class="vline ${viewer.sel.has(i) ? 'sel' : ''}" data-line="${i}" style="left:${l.x * 100}%;top:${l.y * 100}%;width:${l.w * 100}%;height:${l.h * 100}%"></div>` : '').join('');
}
function renderTextBox() {
  const doc = curDoc();
  if (!doc) { $('#vwTextBox').innerHTML = '<div class="muted">Sem texto reconhecido.</div>'; return; }
  const all = (doc.pages || []).flatMap((p, pi) => (p.lines || []).map((l, li) => ({ pi, li, t: l.t })));
  $('#vwTextBox').innerHTML = all.length ? `<div class="acts" style="margin-top:0"><button class="btn btn-ok btn-sm" data-act="readChecked">🔊 Ler as marcadas</button><button class="btn btn-2 btn-sm" data-act="checkAll">☑️ Marcar todas</button></div>` +
    all.map(x => `<label class="check" style="min-height:40px;font-weight:600"><input type="checkbox" class="tl" data-p="${x.pi}" data-l="${x.li}">${esc(x.t)}</label>`).join('')
    : '<div class="muted">Ainda não há texto reconhecido neste documento.</div>';
}
function linesInBox(b) { // b em % → linhas que cruzam a área
  const r = { x1: b.left / 100, y1: b.top / 100, x2: (b.left + b.width) / 100, y2: (b.top + b.height) / 100 };
  return curLines().map((l, i) => ({ l, i })).filter(({ l }) => l.w && l.x < r.x2 && l.x + l.w > r.x1 && l.y < r.y2 && l.y + l.h > r.y1);
}
(function markingSetup() {
  const paper = $('#vwPaper'); let start = null;
  const pt = e => { const r = paper.getBoundingClientRect(); return { x: Math.max(0, Math.min(100, (e.clientX - r.left) / r.width * 100)), y: Math.max(0, Math.min(100, (e.clientY - r.top) / r.height * 100)) }; };
  const rect = (a, b) => ({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) });
  paper.addEventListener('pointerdown', e => { if (!viewer.marking) return; e.preventDefault(); start = pt(e); paper.setPointerCapture(e.pointerId); });
  paper.addEventListener('pointermove', e => { if (start) setBox(rect(start, pt(e))); });
  paper.addEventListener('pointerup', e => {
    if (!start) return; const b = rect(start, pt(e)); start = null;
    if (b.width < 3 || b.height < 2) return;
    const mode = viewer.marking; viewer.marking = null; $('#vwPort').classList.remove('marking');
    $('#vwReadPart').textContent = '✋ Ler uma parte'; $('#vwMark').textContent = '🖍️ Marcar posologia';
    if (mode === 'pos') { const doc = curDoc(); if (doc) { doc.box = b; doc.updatedAt = new Date().toISOString(); save(); } toast('✅ Destaque salvo'); return; }
    const hit = linesInBox(b); viewer.sel = new Set(hit.map(h => h.i)); renderLineBoxes();
    if (!hit.length) { toast('Não achei texto nessa parte. Tente pegar uma área maior.'); setBox(null); return; }
    speakLong(hit.map(h => h.l.t).join('. ')); setTimeout(() => setBox(viewer.page === 0 && curDoc() ? curDoc().box : null), 1500);
  });
  $('#vwLines').addEventListener('click', e => {
    const el = e.target.closest('.vline'); if (!el || viewer.marking) return;
    const i = Number(el.dataset.line), l = curLines()[i]; if (!l) return;
    viewer.sel = new Set([i]); renderLineBoxes(); speakLong(l.t);
  });
})();

/* ---------- formulário de documento (depois de fotografar) ---------- */
async function openDocForm(pages, preset = {}) {
  pendingDoc = { pages: pages || [], preset };
  const f = $('#fDocForm'); f.reset();
  f.elements.kind.value = preset.kind || 'Outro'; f.elements.title.value = preset.title || ''; f.elements.specialty.value = preset.specialty || '';
  f.elements.doctor.value = preset.doctor || ''; f.elements.date.value = preset.date || dateKey();
  $('#docMedSel').innerHTML = '<option value="">— nenhum —</option>' + liveMeds().map(m => `<option value="${m.id}">${esc(m.name)} ${esc(m.dose)}</option>`).join('');
  if (preset.medId) $('#docMedSel').value = preset.medId;
  $('#docPages').innerHTML = pendingDoc.pages.map(p => `<img class="thumb" src="${p.src}" alt="página">`).join('') + `<span class="small muted">${pendingDoc.pages.length} página(s)${pendingDoc.pages.some(p => p.lines && p.lines.length) ? ' • texto reconhecido ✅' : ''}</span>`;
  openModal('mDoc');
}
/** Guarda páginas (imagens no IndexedDB) e devolve a lista para o documento */
async function storePages(pages) {
  const out = [];
  for (const p of pages) { const imageId = uid('img'); await IDB.put(imageId, p.src); out.push({ imageId, lines: p.lines || [], text: p.text || '' }); }
  return out;
}
async function createDoc(pages, meta) {
  const doc = { id: uid('doc'), kind: meta.kind || 'Outro', title: meta.title || meta.kind || 'Documento', specialty: meta.specialty || '', doctor: meta.doctor || '',
    date: meta.date || dateKey(), medId: meta.medId || null, pages: await storePages(pages), box: null, updatedAt: new Date().toISOString() };
  if (pages.pdfOrig) { doc.pdfId = uid('pdf'); doc.pdfName = pages.pdfOrig.name; try { await IDB.put(doc.pdfId, pages.pdfOrig.blob); } catch (e) { doc.pdfId = null; } }
  state.docs.push(doc); save();
  pdfCopyToPhone(doc, pages).catch(e => logProblem('cópia do PDF: ' + (e.message || e)));
  return doc;
}
const pdfName = doc => `${fmtD(doc.date || dateKey()).replace(/\//g, '-')} ${norm(`${doc.kind} ${doc.title}`).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'documento'}.pdf`.replace(/\s+/g, '_');
/** Monta o PDF do documento: o original, se veio de um PDF; senão, as fotos com o texto pesquisável por baixo */
async function docPdfBlob(doc, pages) {
  if (doc.pdfId) { const b = await IDB.get(doc.pdfId).catch(() => null); if (b) return b; }
  let pg = pages && pages.length ? pages.map(p => ({ src: p.src, lines: p.lines || [] })) : [];
  if (!pg.length) for (const p of doc.pages || []) { const src = await pageSrc(p); if (src) pg.push({ src, lines: p.lines }); }
  if (!pg.length) return null;
  return buildPdf(pg, `${doc.kind} - ${doc.title}`);
}
/** Guarda uma cópia em PDF na pasta Documentos/AgendaMedica do celular (dá para abrir em qualquer app de arquivos) */
async function pdfCopyToPhone(doc, pages) {
  if (!NATIVE || cfg().savePdf === false || !plug('Filesystem')) return;
  const blob = await docPdfBlob(doc, pages); if (!blob) return;
  const name = pdfName(doc);
  await plug('Filesystem').writeFile({ path: `AgendaMedica/${name}`, data: await blobToBase64(blob), directory: 'DOCUMENTS', recursive: true });
  doc.pdfFile = `Documentos/AgendaMedica/${name}`; save();
}
$('#fDocForm').addEventListener('submit', async e => {
  e.preventDefault(); const fd = new FormData(e.target);
  if (!pendingDoc || !pendingDoc.pages.length) { toast('Fotografe o documento primeiro.'); return; }
  const doc = await createDoc(pendingDoc.pages, { kind: fd.get('kind'), title: String(fd.get('title')).trim(), specialty: String(fd.get('specialty')).trim(), doctor: String(fd.get('doctor')).trim(), date: fd.get('date'), medId: fd.get('medId') || null });
  pendingDoc = null; render(); closeModal('mDoc'); speak('Documento guardado.');
  if (!doc.pages.some(p => p.lines.length) && window.ocrDocInBackground) ocrDocInBackground(doc);
});

/* ---------- PDF ---------- */
async function docPdf(doc, med) {
  try {
    toast('📄 Preparando o PDF...');
    if (doc) {
      const blob = await docPdfBlob(doc); if (!blob) { toast('As fotos deste documento estão em outro celular.'); return; }
      await downloadOrShare(blob, pdfName(doc)); return;
    }
    const blob = await buildPdf([{ src: recipeSVG(med).src, lines: [] }], `Receita - ${med.name}`);
    await downloadOrShare(blob, `receita-${norm(med.name).replace(/[^a-z0-9]+/g, '-')}.pdf`);
  } catch (e) { toast('⚠️ Não consegui gerar o PDF: ' + e.message); }
}

Object.assign(ACT, {
  newDoc: () => ACT.scanKind('outro'),
  viewMed: id => openViewer({ medId: id }), viewDoc: id => openViewer({ docId: id }),
  vwPage: d => { const doc = curDoc(); if (!doc) return; const n = (doc.pages || []).length; viewer.page = (viewer.page + Number(d) + n) % n; viewer.sel = new Set(); showPage(); },
  zoom: d => { const z = Number(d); viewer.zoom = z === 0 ? 1 : Math.max(1, Math.min(4, viewer.zoom + z)); $('#vwPaper').style.width = viewer.zoom * 100 + '%'; },
  markBox: () => { viewer.marking = viewer.marking === 'pos' ? null : 'pos'; $('#vwPort').classList.toggle('marking', !!viewer.marking); $('#vwMark').textContent = viewer.marking ? '✋ Arraste sobre a posologia' : '🖍️ Marcar posologia'; viewer.zoom = 1; $('#vwPaper').style.width = '100%'; },
  readPart: () => { viewer.marking = viewer.marking === 'read' ? null : 'read'; $('#vwPort').classList.toggle('marking', !!viewer.marking); $('#vwReadPart').textContent = viewer.marking ? '👆 Passe o dedo sobre o trecho' : '✋ Ler uma parte'; if (viewer.marking) toast('Passe o dedo sobre a parte que quer ouvir'); },
  readAll: () => {
    const doc = curDoc(), med = state.meds.find(x => x.id === viewer.medId);
    if (doc && docText(doc)) { speakLong(`${doc.kind}: ${doc.title}. ${docText(doc)}`); return; }
    let t = doc ? `${doc.kind}: ${doc.title}. ${doc.doctor ? 'Médico: ' + doc.doctor + '.' : ''} ` : '';
    if (med) t += `Receita de ${med.doctor || 'seu médico'}. ${med.name}, ${med.dose}. ${med.purpose ? 'Para ' + med.purpose + '.' : ''} ${num(med.perDose) || 1} ${unitOf(med)}, ${med.route || formOf(med)[4]}. ${med.instr || ''} Horários: ${(med.times || []).map(sayTime).join(' e ')}. ${freqLabel(med)}.`;
    if (doc && !docText(doc)) t += ' O texto deste documento ainda não foi reconhecido.';
    speakLong(t || 'Documento sem descrição.');
  },
  speakDoc: () => ACT.readAll(),
  stopRead: () => stopReading(),
  vwText: () => { const b = $('#vwTextBox'); b.style.display = b.style.display === 'none' ? '' : 'none'; if (b.style.display !== 'none') renderTextBox(); },
  checkAll: () => document.querySelectorAll('#vwTextBox .tl').forEach(c => c.checked = true),
  readChecked: () => {
    const doc = curDoc(); if (!doc) return;
    const t = [...document.querySelectorAll('#vwTextBox .tl:checked')].map(c => doc.pages[c.dataset.p].lines[c.dataset.l].t);
    if (!t.length) { toast('Marque as linhas que quer ouvir.'); return; } speakLong(t.join('. '));
  },
  docPdf: () => docPdf(curDoc(), curDoc() ? null : state.meds.find(m => m.id === viewer.medId)),
  docPdfId: id => docPdf(state.docs.find(d => d.id === id)),
  docOcr: async () => { const doc = curDoc(); if (!doc) return; if (window.ocrDocInBackground) { toast('🔎 Reconhecendo o texto...'); await ocrDocInBackground(doc, true); showPage(); } },
  docAddPage: async () => {
    const doc = curDoc(); if (!doc || !window.capturePages) return;
    const pages = await capturePages({ multi: true }); if (!pages.length) return;
    if (window.ocrPages) await ocrPages(pages);
    doc.pages.push(...await storePages(pages)); doc.updatedAt = new Date().toISOString(); save(); render();
    viewer.page = doc.pages.length - 1; showPage(); toast(`➕ ${pages.length} página(s) adicionada(s)`);
  },
  delDoc: () => {
    const d = curDoc(); if (!d || !confirm('Apagar este documento do celular?')) return;
    for (const p of d.pages || []) if (p.imageId) IDB.del(p.imageId); if (d.pdfId) IDB.del(d.pdfId);
    state.docs = state.docs.filter(x => x.id !== d.id); state.deleted[d.id] = new Date().toISOString(); save(); render(); closeModal('mView');
  }
});

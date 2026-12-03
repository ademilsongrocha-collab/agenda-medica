/* Agenda Médica — abrir PDF ou foto anexada do celular.
   PDF digital (de laboratório, hospital, e-mail): o texto é tirado direto do arquivo, sem erro de leitura.
   PDF escaneado (só imagem): as páginas viram imagens e o celular reconhece o texto como numa foto.
   Usa o pdf.js (Mozilla, licença Apache 2.0), guardado dentro do app (funciona sem internet). */
let _pdfjs = null;
async function pdfLib() {
  if (_pdfjs) return _pdfjs;
  const base = new URL('js/vendor/pdfjs/', location.href).href;
  const lib = await import(base + 'pdf.min.js');
  lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
  _pdfjs = { lib, base };
  return _pdfjs;
}

/** Junta os pedaços de texto do PDF em linhas, com a posição de cada linha na página (0 a 1) */
function pdfLines(items, vp, Util, W, H) {
  const parts = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const tx = Util.transform(vp.transform, it.transform), h = Math.hypot(tx[2], tx[3]) || 10;
    const w = (it.width || 0) * vp.scale;
    parts.push({ s: it.str, x: tx[4], base: tx[5], h, w });
  }
  parts.sort((a, b) => Math.abs(a.base - b.base) < Math.min(a.h, b.h) * 0.45 ? a.x - b.x : a.base - b.base);
  const lines = [];
  for (const p of parts) {
    const L = lines[lines.length - 1];
    if (L && Math.abs(L.base - p.base) < Math.min(L.h, p.h) * 0.45) {
      const gap = p.x - (L.x + L.w);
      L.t += gap > p.h * 2.5 ? '   ' : gap > p.h * 0.15 && !/\s$/.test(L.t) && !/^\s/.test(p.s) ? ' ' : '';
      L.t += p.s; L.w = Math.max(L.w, p.x + p.w - L.x); L.h = Math.max(L.h, p.h);
    } else lines.push({ t: p.s, x: p.x, base: p.base, h: p.h, w: p.w });
  }
  return lines.map(l => ({ t: l.t.replace(/\s+$/, ''), x: l.x / W, y: (l.base - l.h * 0.85) / H, w: l.w / W, h: (l.h * 1.1) / H })).filter(l => l.t.trim());
}

/**
 * Converte um PDF em páginas no mesmo formato das fotos: {src (imagem), lines, text, fromPdf}
 * @param {ArrayBuffer} data
 */
async function pdfToPages(data, { max = 12, onStep } = {}) {
  const { lib, base } = await pdfLib();
  const task = lib.getDocument({
    data: new Uint8Array(data.slice(0)), standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/',
    isEvalSupported: false, enableXfa: false, useSystemFonts: false
  });
  const doc = await task.promise;
  const n = Math.min(doc.numPages, max), pages = [];
  for (let i = 1; i <= n; i++) {
    if (onStep) onStep(i, n);
    const pg = await doc.getPage(i);
    const v1 = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: Math.min(3, 1800 / Math.max(v1.width, v1.height)) });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await pg.render({ canvas: c, viewport: vp }).promise;
    let lines = [];
    try { const tc = await pg.getTextContent(); lines = pdfLines(tc.items, vp, lib.Util, c.width, c.height); } catch (e) {}
    const text = lines.map(l => l.t).join('\n');
    // Pouco texto = PDF escaneado: deixa sem linhas para o celular reconhecer a imagem
    const ok = text.replace(/[^a-z0-9]/gi, '').length >= 25;
    pages.push({ src: c.toDataURL('image/jpeg', 0.85), lines: ok ? lines : [], text: ok ? text : '', fromPdf: ok });
    pg.cleanup();
  }
  pages.total = doc.numPages;
  try { await task.destroy(); } catch (e) {}
  return pages;
}

/** Abre o seletor de arquivos do celular (PDF ou fotos). Devolve páginas; se for PDF, guarda o original em pages.pdfOrig */
function pickFiles(multi = true) {
  return new Promise(res => {
    const inp = document.createElement('input'); inp.type = 'file';
    inp.accept = 'application/pdf,.pdf,image/*'; inp.multiple = !!multi; inp.style.display = 'none';
    document.body.appendChild(inp);
    let settled = false;
    const done = v => { if (settled) return; settled = true; inp.remove(); res(v); };
    inp.addEventListener('cancel', () => done([]));
    inp.addEventListener('change', async () => {
      const out = [];
      try {
        for (const f of [...inp.files].slice(0, 10)) {
          const isPdf = /pdf/i.test(f.type) || /\.pdf$/i.test(f.name);
          if (isPdf) {
            scanProgress('Abrindo o PDF...', 0.1);
            const buf = await f.arrayBuffer();
            const pgs = await pdfToPages(buf, { onStep: (i, n) => scanProgress(`Abrindo a página ${i} de ${n} do PDF...`, 0.1 + 0.4 * i / n) });
            if (pgs.total > pgs.length) toast(`O PDF tem ${pgs.total} páginas; usei as ${pgs.length} primeiras.`);
            out.push(...pgs);
            if (!out.pdfOrig) out.pdfOrig = { blob: new Blob([buf], { type: 'application/pdf' }), name: f.name };
          } else {
            const url = URL.createObjectURL(f), img = await loadImg(url);
            out.push({ src: await shrinkImg(img) }); URL.revokeObjectURL(url);
          }
        }
      } catch (e) {
        logProblem('abrir arquivo: ' + (e.message || e));
        toast('⚠️ Não consegui abrir este arquivo' + (/password/i.test(e.name + e.message) ? ' (o PDF tem senha).' : ': ' + (e.message || e)));
      }
      done(out);
    });
    inp.click();
  });
}

/* ---------- descobrir sozinho que tipo de papel é ---------- */
function classifyDoc(text) {
  const n = norm(text), score = { receita: 0, consulta: 0, nota: 0, farmacia: 0, outro: 0 };
  const add = (k, re, w = 1) => { const m = n.match(re); if (m) score[k] += w * Math.min(3, m.length); };
  add('nota', /cupom fiscal|nfc-?e|nota fiscal|danfe|cnpj|valor total|total r\$|forma de pagamento|troco|valor pago/g, 2);
  add('farmacia', /farmacia popular|farmacia cidada|aqui tem farmacia popular|proxima retirada|retirada|dispensa(cao|do)|programa/g, 2);
  add('consulta', /agendamento|agendad[oa]|marcacao|comparecer|data d[ao] (consulta|exame)|horario|chegar com|preparo|jejum|guia|senha de atendimento|solicito|solicitacao de exames?|pedido de exames?/g, 1.5);
  add('receita', /receita|receituario|uso oral|uso continuo|uso externo|posologia|tomar|comprimidos?|capsulas?|gotas|\d+\s?mg\b|de \d+ em \d+ horas|ao dia|\bcp\b|\bcpr\b/g, 1);
  add('outro', /resultado|laudo|valores? de referencia|metodo|material:|atestado|conclusao|impressao diagnostica/g, 2);
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
  return best[1] >= 2 ? best[0] : 'outro';
}

window.pdfToPages = pdfToPages; window.pickFiles = pickFiles; window.classifyDoc = classifyDoc;

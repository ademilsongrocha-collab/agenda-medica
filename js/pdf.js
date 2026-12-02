/* =====================================================================
   PDF gerado no celular, sem bibliotecas.
   Cada página = foto do documento (JPEG). Por cima, uma camada de texto
   invisível com o que foi reconhecido: dá para buscar e copiar no PDF.
   ===================================================================== */
(function () {
  const enc = new TextEncoder();
  const WIN = { 0x20AC: 0x80, 0x201A: 0x82, 0x201E: 0x84, 0x2026: 0x85, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97 };
  // Texto em WinAnsi (acentos do português incluídos), já escapado como string literal de PDF
  function pdfStr(str) {
    let s = '';
    for (const ch of String(str ?? '')) {
      let c = ch.codePointAt(0); if (WIN[c]) c = WIN[c]; else if (c > 255) c = 63; // '?'
      if (c === 40 || c === 41 || c === 92) s += '\\' + String.fromCharCode(c);
      else if (c < 32 || c > 126) s += '\\' + c.toString(8).padStart(3, '0');
      else s += String.fromCharCode(c);
    }
    return '(' + s + ')';
  }
  const b64ToBytes = b64 => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('imagem inválida')); i.src = src; });
  async function toJpeg(src) {
    const img = await loadImg(src), w = img.naturalWidth || 800, h = img.naturalHeight || 1100;
    if (/^data:image\/jpe?g/.test(src)) return { bytes: b64ToBytes(src.split(',')[1]), w, h };
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
    return { bytes: b64ToBytes(c.toDataURL('image/jpeg', 0.88).split(',')[1]), w, h };
  }
  const pdfDate = d => `D:${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`;

  /** pages: [{ src: dataURL, lines: [{ t, x, y, w, h }] (coordenadas 0..1) }] */
  async function buildPdf(pages, title) {
    const objs = [null, null, null, null]; // 1 catálogo, 2 páginas, 3 fonte, 4 informações
    const add = parts => { objs.push(parts); return objs.length; };
    const kids = [], W = 595.28; // largura A4 em pontos
    for (const pg of pages) {
      if (!pg || !pg.src) continue;
      const j = await toJpeg(pg.src), H = W * j.h / j.w;
      const img = add([enc.encode(`<< /Type /XObject /Subtype /Image /Width ${j.w} /Height ${j.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${j.bytes.length} >>\nstream\n`), j.bytes, enc.encode('\nendstream')]);
      let c = `q ${W.toFixed(2)} 0 0 ${H.toFixed(2)} 0 0 cm /Im0 Do Q\n`;
      const lines = (pg.lines || []).filter(l => l && l.t && l.w > 0 && l.h > 0);
      if (lines.length) {
        c += 'BT 3 Tr\n'; // 3 = texto invisível
        for (const l of lines) {
          const fs = Math.max(3, l.h * H * 0.82), est = Math.max(1, [...String(l.t)].length * 0.5 * fs), tz = Math.max(10, Math.min(500, (l.w * W) / est * 100));
          c += `/F1 ${fs.toFixed(1)} Tf ${tz.toFixed(1)} Tz 1 0 0 1 ${(l.x * W).toFixed(1)} ${(H - (l.y + l.h) * H + l.h * H * 0.18).toFixed(1)} Tm ${pdfStr(l.t)} Tj\n`;
        }
        c += 'ET\n';
      }
      const cb = enc.encode(c);
      const cont = add([enc.encode(`<< /Length ${cb.length} >>\nstream\n`), cb, enc.encode('\nendstream')]);
      kids.push(add([enc.encode(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Resources << /XObject << /Im0 ${img} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${cont} 0 R >>`)]));
    }
    if (!kids.length) throw new Error('Nenhuma página com imagem para gerar o PDF.');
    objs[0] = [enc.encode('<< /Type /Catalog /Pages 2 0 R >>')];
    objs[1] = [enc.encode(`<< /Type /Pages /Kids [${kids.map(n => n + ' 0 R').join(' ')}] /Count ${kids.length} >>`)];
    objs[2] = [enc.encode('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')];
    objs[3] = [enc.encode(`<< /Title ${pdfStr(title || 'Documento')} /Producer (Agenda Medica Familiar) /CreationDate (${pdfDate(new Date())}) >>`)];
    const head = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10, 37, 226, 227, 207, 211, 10]); // %PDF-1.4 + binário
    const chunks = [head], offsets = []; let off = head.length;
    objs.forEach((parts, i) => {
      offsets.push(off);
      const a = enc.encode(`${i + 1} 0 obj\n`), z = enc.encode('\nendobj\n');
      chunks.push(a, ...parts, z); off += a.length + parts.reduce((s, p) => s + p.length, 0) + z.length;
    });
    chunks.push(enc.encode(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
      `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${off}\n%%EOF\n`));
    return new Blob(chunks, { type: 'application/pdf' });
  }
  window.buildPdf = buildPdf;
  window.loadImg = loadImg;
})();

/* =====================================================================
   Cadastro de remédio por voz
   A pessoa pode falar tudo de uma vez ("Losartana 50 miligramas, às 8 da
   manhã e às 8 da noite, para pressão") ou responder pergunta por pergunta.
   No fim, o app abre a ficha preenchida para conferir e salvar.
   ===================================================================== */
function speakAsync(text) {
  feedback('🔊 ' + text);
  if (NATIVE && plug('TextToSpeech')) { const t = plug('TextToSpeech'); return t.stop().catch(() => {}).then(() => t.speak({ text, lang: 'pt-BR', rate: 0.9, pitch: 1, volume: 1 })).catch(() => {}); }
  if (!('speechSynthesis' in window)) return Promise.resolve();
  return new Promise(res => {
    speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'pt-BR'; if (ptVoice) u.voice = ptVoice; u.rate = 0.9;
    let ok = false; const fim = () => { if (!ok) { ok = true; res(); } }; u.onend = fim; u.onerror = fim; speechSynthesis.speak(u); setTimeout(fim, Math.max(5000, text.length * 95));
  });
}
async function listenOnce() {
  if (NATIVE) { const m = await nativeListen(); return m == null ? null : (m[0] || ''); }
  if (!SR) return null;
  return new Promise(res => {
    const r = new SR(); r.lang = 'pt-BR'; r.maxAlternatives = 1; r.interimResults = false; let got = '';
    r.onresult = e => { got = e.results[0][0].transcript; };
    r.onerror = () => {};
    r.onend = () => { listening = false; setVoiceBtn(); res(got); };
    try { r.start(); listening = true; setVoiceBtn(); feedback('🎙️ Pode falar...'); } catch (e) { res(''); }
  });
}
async function ask(q) {
  await speakAsync(q); let a = await listenOnce();
  if (a === null) return null;
  if (!a) { await speakAsync('Não ouvi. ' + q); a = await listenOnce(); }
  return a || '';
}
const UNITS = { miligrama: 'mg', miligramas: 'mg', mg: 'mg', micrograma: 'mcg', microgramas: 'mcg', mcg: 'mcg', grama: 'g', gramas: 'g', g: 'g', mililitro: 'ml', mililitros: 'ml', ml: 'ml', ui: ' UI', unidades: ' UI', gota: ' gotas', gotas: ' gotas', '%': '%' };
/** Interpreta uma fala sobre um remédio. firstAnswer = a frase pode começar pelo nome */
function parseMedSpeech(raw, firstAnswer) {
  const n = norm(wordsToDigits(norm(raw))).replace(/(\d+)\s+e\s+meia\b/g, '$1:30').replace(/(\d+)\s+e\s+meio\b/g, '$1.5').replace(/\s+/g, ' ').trim();
  const o = {};
  const dm = n.match(/(\d+(?:[.,]\d+)?)\s*(miligramas?|mg|microgramas?|mcg|gramas?|\bg\b|mililitros?|ml|ui|unidades|gotas?|%)/);
  if (dm) o.dose = dm[1].replace(',', '.') + (UNITS[dm[2]] || dm[2]);
  // horários: "às 8 da noite", "8 horas", "meio-dia", "de 12 em 12 horas", "de manhã e à noite"
  const times = [];
  for (const m of n.matchAll(/\b(?:as|a|ao)\s+(\d{1,2})(?::(\d{2}))?(?:\s*(?:horas?|h))?(?:\s+da\s+(manha|tarde|noite|madrugada))?/g)) {
    let h = +m[1]; if ((m[3] === 'tarde' || m[3] === 'noite') && h < 12) h += 12; if (h <= 23) times.push(`${pad(h)}:${m[2] || '00'}`);
  }
  for (const m of n.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(?:horas?|h)\b(?:\s+da\s+(manha|tarde|noite))?/g)) {
    let h = +m[1]; if ((m[3] === 'tarde' || m[3] === 'noite') && h < 12) h += 12; if (h <= 23) times.push(`${pad(h)}:${m[2] || '00'}`);
  }
  for (const m of n.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s+da\s+(manha|tarde|noite)/g)) { let h = +m[1]; if (m[3] !== 'manha' && h < 12) h += 12; times.push(`${pad(h)}:${m[2] || '00'}`); }
  if (/meio[- ]?dia/.test(n)) times.push('12:00'); if (/meia[- ]?noite/.test(n)) times.push('00:00');
  const hasTimeWords = /manha|tarde|noite|almoco|jantar|dormir|deitar|jejum|vez|\bx ao dia|em \d+ horas|\/\s*\d+\s*h|cafe/.test(n);
  if (times.length) o.times = [...new Set(times)].sort();
  else if (hasTimeWords) o.times = freqToTimes(n);
  o.timesSaid = !!(times.length || hasTimeWords);
  const pi = n.search(/\b(serve )?(para|pra)\b/);
  if (pi >= 0) {
    let rest = n.slice(pi).replace(/^(serve )?(para|pra)\s+(o |a |os |as )?/, '');
    rest = rest.split(/\s(?:as|a|ao|de manha|a noite|de noite|a tarde|todo|toda|todos|uma vez|duas vezes|tres vezes|e tomo|tomo|\d)\b/)[0].trim();
    if (rest.length >= 3 && !/^(tomar|o remedio)$/.test(rest)) o.purpose = rest;
  }
  if (/comprimido|capsula|gota|xarope|injec|insulina|pomada|creme|bombinha|inala|cha\b|sache|colirio|spray|adesivo|sublingual|supositorio/.test(n)) o.form = detectForm(n);
  if (/\d+(?:[.,]\d+)?\s*(comprimidos?|capsulas?|gotas?|jatos?|ml|saches?)|meio comprimido/.test(n.replace(dm ? dm[0] : '###', ''))) o.perDose = detectPerDose(n.replace(dm ? dm[0] : '###', ''));
  const fq = detectFreq(n); if (fq.type !== 'todos' || fq.end) o.freq = fq;
  const food = detectFood(n); if (food !== 'Tanto faz') o.withFood = food;
  if (firstAnswer) {
    let name = String(raw).trim();
    const cut = name.search(/\s(\d|de \d|para |pra |as \d|às \d|à noite|de manhã|uma vez|duas vezes)/i); if (cut > 0) name = name.slice(0, cut);
    if (dm) { const i = norm(name).indexOf(dm[1]); if (i > 0) name = name.slice(0, i); }
    name = name.replace(/^(é o|é a|o remédio|remédio|eu tomo|tomo|o|a)\s+/i, '').replace(/[,.;]+$/, '').trim();
    if (name) o.name = name.split(' ').slice(0, 4).map(w => w.length > 2 ? w[0].toUpperCase() + w.slice(1) : w).join(' ');
  }
  return o;
}
async function voiceAddMed() {
  closeModal('mMed'); closeModal('mScan');
  if (!NATIVE && !SR) { speak('Este aparelho não aceita voz aqui. Vou abrir a ficha para preencher com os dedos.'); openMedForm(); return; }
  const p = { times: [] };
  const a = await ask('Vamos cadastrar um remédio. Qual é o nome? Se quiser, fale tudo de uma vez: nome, dose, horários e para que serve.');
  if (a === null) { openMedForm(); return; }
  if (!a) { speak('Não consegui ouvir. Toque de novo no botão e fale perto do celular.'); return; }
  Object.assign(p, parseMedSpeech(a, true));
  if (!p.name) { const r = await ask('Qual é o nome do remédio, como está na caixa?'); if (r) p.name = parseMedSpeech(r, true).name || r; }
  if (!p.name) { speak('Não entendi o nome. Vou abrir a ficha para você escrever.'); openMedForm(null, p); return; }
  if (!p.dose) { const r = await ask(`Qual é a dose do ${p.name}? Por exemplo: 50 miligramas.`); if (r) { const q = parseMedSpeech(r); p.dose = q.dose || r; if (q.form) p.form = q.form; if (q.perDose) p.perDose = q.perDose; } }
  if (!p.timesSaid) {
    const r = await ask('Em quais horários você toma? Por exemplo: 8 da manhã e 8 da noite.');
    if (r) { const q = parseMedSpeech(r); if (q.times) p.times = q.times; if (q.freq) p.freq = q.freq; if (q.withFood) p.withFood = q.withFood; }
  }
  if (!p.times || !p.times.length) p.times = ['08:00'];
  if (!p.purpose) { const r = await ask('Para que serve esse remédio? Se não souber, diga: não sei.'); if (r && !/nao sei|nao lembro|pular|nada/.test(norm(r))) p.purpose = parseMedSpeech('para ' + r.replace(/^(é |e |serve )?(para|pra)\s+/i, '')).purpose || r; }
  const resumo = `${p.name}, ${p.dose || 'sem dose'}, ${p.times.map(sayTime).join(' e ')}${p.purpose ? ', para ' + p.purpose : ''}`;
  await speakAsync(`Entendi: ${resumo}. Vou abrir a ficha. Confira e toque em salvar.`);
  openMedForm(null, p);
}
window.parseMedSpeech = parseMedSpeech;
Object.assign(ACT, { voiceMed: () => voiceAddMed() });

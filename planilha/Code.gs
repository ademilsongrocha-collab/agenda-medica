/**
 * AGENDA MÉDICA FAMILIAR — Planilha + avisos para a família (Google Apps Script)
 * ---------------------------------------------------------------------------
 * O que este script faz:
 *  1. Monta a planilha (abas Painel, Medicamentos, Doses, Medições, Consultas, Família, Avisos, Leia-me).
 *  2. Recebe do app tudo o que é registrado (fila offline, envio em lote).
 *  3. Devolve ao app os remédios e consultas que a família editar na planilha.
 *  4. Avisa os filhos cadastrados na aba "Família": notificação push (app ntfy), e-mail, Telegram
 *     e, se quiser, grupo de WhatsApp via API (Evolution ou Z-API).
 *  5. A cada 30 min confere remédio não confirmado, véspera de consulta e estoque acabando.
 *  6. Cria lembretes na Google Agenda (remédios diários e consultas, com convite para a família).
 *
 * Instalação: veja o arquivo GUIA-DE-INSTALACAO.md. Resumo: cole este código em
 * Extensões > Apps Script, rode "configurar" e implante como App da Web.
 */

const TZ = 'America/Sao_Paulo';
const ABA = { painel: 'Painel', meds: 'Medicamentos', doses: 'Doses', med: 'Medicoes', cons: 'Consultas', fam: 'Familia', avisos: 'Avisos', leia: 'Leia-me' };

/* ===================== CONFIGURAÇÃO ===================== */

const PADROES = {
  NOME_PACIENTE: 'Dona Maria Rocha',
  NTFY_SERVIDOR: 'https://ntfy.sh',
  NTFY_TOPICO: '',                 // gerado no configurar()
  TELEGRAM_BOT_TOKEN: '',          // token do robô criado no @BotFather
  TELEGRAM_GRUPO: '',              // ID do grupo (número negativo) — preenchido pelo menu
  TELEGRAM_GRUPO_RECEBE: 'Tudo',   // Tudo | Só alertas | Só boletim
  WHATSAPP_PROVEDOR: 'nenhum',     // nenhum | evolution | zapi
  WHATSAPP_GRUPO: '120363294817592841@g.us',
  EVOLUTION_URL: '', EVOLUTION_INSTANCIA: '', EVOLUTION_APIKEY: '',
  ZAPI_INSTANCIA: '', ZAPI_TOKEN: '', ZAPI_CLIENT_TOKEN: '',
  AGENDA_ID: '',                   // vazio = agenda principal de quem instalou
  LEMBRETES_REMEDIOS_NA_AGENDA: 'sim',
  CONVIDAR_FAMILIA_PARA_CONSULTAS: 'sim',
  MINUTOS_ATE_ALERTA_DE_ESQUECIMENTO: '60',
  BOLETIM_HORA: '21',
  APP_URL: '',                     // endereço do app no GitHub Pages, ex.: https://usuario.github.io/agenda-medica/
  WEBAPP_URL: '',                  // endereço /exec desta planilha (preenchido pelo menu Conectar celular)
  TOKEN: ''                        // gerado no configurar()
};
function P() { const p = PropertiesService.getScriptProperties().getProperties(); return Object.assign({}, PADROES, p); }

function onOpen() {
  SpreadsheetApp.getUi().createMenu('❤️ Agenda Médica')
    .addItem('1️⃣ Instalar (primeira vez)', 'configurar')
    .addItem('2️⃣ Como publicar o app da Web', 'ajudaImplantar')
    .addItem('3️⃣ 📲 Conectar celular (link e QR Code)', 'conectarCelular')
    .addSeparator()
    .addItem('Ver código de acesso', 'mostrarAcesso')
    .addSeparator()
    .addItem('Testar aviso para a família', 'testarAvisos')
    .addItem('Conectar grupo do Telegram', 'descobrirTelegram')
    .addItem('Descobrir ID do grupo do WhatsApp (API)', 'descobrirGrupoWhatsApp')
    .addItem('Enviar boletim de hoje agora', 'boletimDiario')
    .addItem('Conferir remédios agora', 'verificar')
    .addItem('Refazer lembretes na Google Agenda', 'refazerAgenda')
    .addToUi();
}

/* ===================== MONTAGEM DA PLANILHA ===================== */

function configurar() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);
  const ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties();
  // Cópia feita a partir do modelo? Gera código e tópico NOVOS (nunca reaproveita os do modelo) e oferece limpar dados.
  if (props.getProperty('SHEET_ID') && props.getProperty('SHEET_ID') !== ss.getId()) {
    props.deleteProperty('TOKEN'); props.deleteProperty('NTFY_TOPICO'); props.deleteProperty('WEBAPP_URL');
    if (ui.alert('Esta é uma planilha nova, copiada do modelo.', 'Apagar registros que tenham vindo junto do modelo (remédios, doses, medições, consultas, família)?', ui.ButtonSet.YES_NO) === ui.Button.YES)
      [ABA.meds, ABA.doses, ABA.med, ABA.cons, ABA.fam, ABA.avisos].forEach(n => { const sh = ss.getSheetByName(n); if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getMaxColumns()).clearContent(); });
  }
  props.setProperty('SHEET_ID', ss.getId());
  const atual = props.getProperties();
  const novos = {};
  if (!atual.NOME_PACIENTE || atual.NOME_PACIENTE === PADROES.NOME_PACIENTE) {
    const r = ui.prompt('Nome do paciente', 'Como aparece nos avisos (ex.: Dona Maria Rocha):', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() === ui.Button.OK && r.getResponseText().trim()) novos.NOME_PACIENTE = r.getResponseText().trim();
  }
  if (!atual.APP_URL) {
    const r = ui.prompt('Endereço do aplicativo', 'Cole o endereço do app publicado no GitHub Pages (ex.: https://usuario.github.io/agenda-medica/). Pode deixar em branco e preencher depois.', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() === ui.Button.OK && r.getResponseText().trim()) novos.APP_URL = r.getResponseText().trim();
  }
  for (const k in PADROES) if (atual[k] === undefined) novos[k] = PADROES[k];
  if (!atual.TOKEN) novos.TOKEN = aleatorio(10);
  if (!atual.NTFY_TOPICO) novos.NTFY_TOPICO = 'agenda-medica-' + aleatorio(10).toLowerCase();
  props.setProperties(novos);

  aba(ABA.meds, ['ID', 'Remédio', 'Dose', 'Horários', 'Como tomar', 'Especialidade', 'Médico', 'CRM', 'Comprimidos por vez',
    'Estoque contado', 'Data da contagem', 'Doses por dia', 'Estoque atual', 'Dias restantes', 'Receita vale até', 'Ativo', 'Atualizado em', 'Agenda (sistema)', 'Aviso estoque (sistema)'],
    [80, 180, 80, 120, 260, 130, 170, 110, 90, 90, 130, 80, 90, 90, 110, 90, 170, 120, 120]);
  aba(ABA.doses, ['Data', 'Horário', 'Remédio', 'Dose', 'Situação', 'Confirmado em', 'Origem', 'ID Remédio', 'ID'], [95, 70, 180, 80, 150, 140, 120, 90, 200]);
  aba(ABA.med, ['Data/Hora', 'Tipo', 'Sistólica', 'Diastólica', 'Pulso', 'Glicose', 'Momento', 'Avaliação', 'Origem', 'ID'], [140, 80, 80, 80, 70, 70, 120, 180, 80, 160]);
  aba(ABA.cons, ['ID', 'Data/Hora', 'Tipo', 'Especialidade', 'Descrição', 'Médico', 'Local', 'Preparo', 'Situação', 'Atualizado em', 'Evento (sistema)', 'Aviso véspera (sistema)'],
    [80, 140, 150, 130, 240, 170, 240, 240, 100, 170, 120, 120]);
  aba(ABA.fam, ['Nome', 'Parentesco', 'Receber', 'E-mail', 'Telegram (ID)', 'Tópico ntfy para assinar', 'Observações'], [150, 110, 130, 220, 120, 300, 220]);
  aba(ABA.avisos, ['Data/Hora', 'Tipo', 'Mensagem', 'Canais', 'Erros'], [140, 90, 420, 200, 260]);

  const sm = ss.getSheetByName(ABA.meds), sd = ss.getSheetByName(ABA.doses), sv = ss.getSheetByName(ABA.med), sc = ss.getSheetByName(ABA.cons), sf = ss.getSheetByName(ABA.fam);
  // Fórmulas que se estendem sozinhas (não apague a linha 1)
  sm.getRange('L1').setFormula('={"Doses por dia";ARRAYFORMULA(IF(D2:D="",,LEN(REGEXREPLACE(D2:D,"[^:]",""))))}');
  sm.getRange('M1').setFormula('={"Estoque atual";ARRAYFORMULA(IF((A2:A="")+(J2:J=""),,IFERROR(J2:J-IF(I2:I="",1,I2:I)*COUNTIFS(Doses!H2:H,A2:A,Doses!E2:E,"Tomado*",Doses!F2:F,">="&K2:K),J2:J)))}');
  sm.getRange('N1').setFormula('={"Dias restantes";ARRAYFORMULA(IF((A2:A="")+(M2:M=""),,IFERROR(ROUNDDOWN(IF(M2:M<0,0,M2:M)/(IF(I2:I="",1,I2:I)*L2:L)),"")))}');
  sf.getRange('F1').setFormula('={"Tópico ntfy para assinar";ARRAYFORMULA(IF(A2:A="",,IF(C2:C="Nada","—","' + P().NTFY_TOPICO + '-"&IF(C2:C="Só alertas","alertas",IF(C2:C="Só boletim","boletim","tudo")))))}');

  formato(sm, 'D2:D', '@'); formato(sm, 'K2:K', 'dd/mm/yyyy hh:mm'); formato(sm, 'O2:O', 'dd/mm/yyyy'); formato(sm, 'Q2:Q', '@');
  formato(sd, 'A2:A', 'dd/mm/yyyy'); formato(sd, 'B2:B', '@'); formato(sd, 'F2:F', 'dd/mm/yyyy hh:mm');
  formato(sv, 'A2:A', 'dd/mm/yyyy hh:mm'); formato(sc, 'B2:B', 'dd/mm/yyyy hh:mm'); formato(sc, 'J2:J', '@');
  formato(ss.getSheetByName(ABA.avisos), 'A2:A', 'dd/mm/yyyy hh:mm');

  lista(sm, 'P2:P', ['Sim', 'Suspenso', 'Excluído']);
  lista(sc, 'C2:C', ['Consulta', 'Retorno', 'Exame de laboratório', 'Exame de imagem', 'Outro']);
  lista(sc, 'I2:I', ['Agendada', 'Realizada', 'Cancelada', 'Excluída']);
  lista(sf, 'C2:C', ['Tudo', 'Só alertas', 'Só boletim', 'Nada']);
  sm.hideColumns(18, 2); sc.hideColumns(11, 2);

  cores(sd, 'E2:E', [['Não confirmado', '#fee2e2'], ['Tomado (atrasado)', '#fef3c7'], ['Tomado', '#dcfce7']]);
  cores(sv, 'H2:H', [['Normal', '#dcfce7'], ['muito', '#fee2e2'], ['', '#fef3c7']]);
  const rN = sm.getRange('N2:N');
  sm.setConditionalFormatRules(sm.getConditionalFormatRules().concat([SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND(N2<>"",N2<=7)').setBackground('#fed7aa').setRanges([rN]).build()]));

  if (sf.getLastRow() < 2) sf.getRange(2, 1, 1, 7).setValues([['(nome do filho)', 'Filho(a)', 'Tudo', '', '', '', 'Apague esta linha e cadastre a família']]);
  montarPainel(); montarLeiame();
  ss.setActiveSheet(ss.getSheetByName(ABA.painel));
  instalarGatilhos();

  if (Session.getScriptTimeZone() !== TZ)
    ui.alert('⚠️ Ajuste o fuso do script: em Extensões > Apps Script > ⚙️ Configurações do projeto > Fuso horário > (GMT-03:00) São Paulo. Depois rode "Instalar" de novo.');
  ajudaImplantar();
}

function ajudaImplantar() {
  const html = HtmlService.createHtmlOutput(`<div style="font-family:Arial;font-size:15px;line-height:1.5">
    <h3 style="color:#0f766e;margin-top:0">✅ Planilha montada! Falta 1 passo (exigência do Google)</h3>
    <ol>
      <li>Menu <b>Extensões → Apps Script</b>.</li>
      <li>Botão azul <b>Implantar → Nova implantação</b>.</li>
      <li>Na engrenagem ⚙️ ao lado de "Selecionar tipo", escolha <b>App da Web</b>.</li>
      <li><b>Executar como:</b> Eu &nbsp;•&nbsp; <b>Quem pode acessar:</b> Qualquer pessoa.</li>
      <li><b>Implantar</b> → autorize → <b>copie o URL do app da Web</b> (termina em <code>/exec</code>).</li>
      <li>Volte aqui: menu <b>❤️ Agenda Médica → 3️⃣ Conectar celular</b> e cole o endereço.</li>
    </ol>
    <p style="color:#475569;font-size:13px">"Qualquer pessoa" é necessário para o celular conseguir enviar. Os dados ficam protegidos pelo código de acesso, que só vai no link de conexão.</p></div>`).setWidth(520).setHeight(420);
  SpreadsheetApp.getUi().showModalDialog(html, 'Agenda Médica — publicar');
}

function conectarCelular() {
  const ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties(); let p = P();
  if (!p.TOKEN) { ui.alert('Rode primeiro "1️⃣ Instalar".'); return; }
  let web = p.WEBAPP_URL;
  if (!/\/exec$/.test(web || '')) {
    const r = ui.prompt('Endereço do app da Web', 'Cole o URL que termina em /exec (Implantar → Gerenciar implantações → copiar URL):', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) return;
    web = r.getResponseText().trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(web)) { ui.alert('Esse endereço não termina em /exec. Confira em Implantar → Gerenciar implantações.'); return; }
    props.setProperty('WEBAPP_URL', web);
  }
  let app = p.APP_URL;
  if (!app) {
    const r = ui.prompt('Endereço do aplicativo', 'Cole o endereço do app no GitHub Pages (ex.: https://usuario.github.io/agenda-medica/):', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK || !r.getResponseText().trim()) return;
    app = r.getResponseText().trim(); props.setProperty('APP_URL', app);
  }
  const dados = { u: web, t: p.TOKEN, n: p.NOME_PACIENTE };
  if (p.TELEGRAM_BOT_TOKEN && p.TELEGRAM_GRUPO) dados.tg = { k: p.TELEGRAM_BOT_TOKEN, c: p.TELEGRAM_GRUPO, n: p.TELEGRAM_GRUPO_NOME || '', b: p.TELEGRAM_BOT_USER || '' };
  const link = app.replace(/#.*$/, '') + '#conectar=' + Utilities.base64EncodeWebSafe(JSON.stringify(dados), Utilities.Charset.UTF_8);
  const t = HtmlService.createTemplate(`<div style="font-family:Arial;font-size:15px;text-align:center">
    <p><b>Abra este link no celular de <?= nome ?></b> (Chrome no Android, Safari no iPhone).<br>O app abre já configurado e ligado a esta planilha.</p>
    <div id="qr" style="display:inline-block;padding:8px;background:#fff"></div>
    <p style="color:#475569;font-size:13px">Ou aponte a câmera do celular para o QR Code.</p>
    <textarea id="lk" readonly style="width:100%;height:70px;font-size:12px"><?= link ?></textarea><br>
    <button onclick="var e=document.getElementById('lk');e.select();document.execCommand('copy');this.textContent='✅ Copiado'" style="padding:10px 16px;font-size:15px">📋 Copiar link</button>
    <a href="https://wa.me/?text=<?= encodeURIComponent('Link da Agenda Médica: ' + link) ?>" target="_blank" style="padding:10px 16px;font-size:15px;background:#15803d;color:#fff;border-radius:6px;text-decoration:none;display:inline-block">📲 Enviar no WhatsApp</a>
    <p style="color:#b91c1c;font-size:13px">⚠️ O link contém o código de acesso: envie só para o celular dela ou no privado. Não poste em grupos abertos.</p>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js"><\/script>
    <script>try{var q=qrcode(0,'M');q.addData(<?!= JSON.stringify(link) ?>);q.make();document.getElementById('qr').innerHTML=q.createImgTag(5,8);}catch(e){document.getElementById('qr').textContent='(QR Code indisponível: use o link)';}<\/script></div>`);
  t.link = link; t.nome = p.NOME_PACIENTE; t.encodeURIComponent = encodeURIComponent;
  ui.showModalDialog(t.evaluate().setWidth(520).setHeight(620), '📲 Conectar o celular');
}

function aba(nome, cab, larg) {
  const ss = SpreadsheetApp.getActive(); let sh = ss.getSheetByName(nome);
  if (!sh) sh = ss.insertSheet(nome);
  const r = sh.getRange(1, 1, 1, cab.length);
  const atuais = r.getValues()[0];
  cab.forEach((c, i) => { if (!String(atuais[i]).startsWith('=') && !sh.getRange(1, i + 1).getFormula()) sh.getRange(1, i + 1).setValue(c); });
  r.setFontWeight('bold').setBackground('#0f766e').setFontColor('#ffffff').setWrap(true);
  sh.setFrozenRows(1);
  (larg || []).forEach((w, i) => sh.setColumnWidth(i + 1, w));
  return sh;
}
function formato(sh, a1, f) { sh.getRange(a1).setNumberFormat(f); }
function lista(sh, a1, op) { sh.getRange(a1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(op, true).setAllowInvalid(false).build()); }
function cores(sh, a1, pares) {
  const r = sh.getRange(a1), regras = sh.getConditionalFormatRules();
  pares.forEach(([txt, cor]) => regras.push((txt ? SpreadsheetApp.newConditionalFormatRule().whenTextContains(txt) : SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty()).setBackground(cor).setRanges([r]).build()));
  sh.setConditionalFormatRules(regras);
}
function montarPainel() {
  const sh = SpreadsheetApp.getActive().getSheetByName(ABA.painel) || SpreadsheetApp.getActive().insertSheet(ABA.painel, 0);
  sh.clear(); sh.setColumnWidth(1, 300); sh.setColumnWidth(2, 520);
  const hoje7 = '">="&(TODAY()-6)';
  const linhas = [
    ['❤️ AGENDA MÉDICA FAMILIAR', '=' + JSON.stringify('Paciente: ' + P().NOME_PACIENTE)],
    ['Atualizado em', '=NOW()'],
    ['', ''],
    ['💊 Remédios tomados (últimos 7 dias)', `=IFERROR(COUNTIFS(Doses!A2:A,${hoje7},Doses!E2:E,"Tomado*")/(COUNTIFS(Doses!A2:A,${hoje7},Doses!E2:E,"Tomado*")+COUNTIFS(Doses!A2:A,${hoje7},Doses!E2:E,"Não confirmado")),"-")`],
    ['❌ Doses não confirmadas (7 dias)', `=COUNTIFS(Doses!A2:A,${hoje7},Doses!E2:E,"Não confirmado")`],
    ['🛒 Remédios acabando (até 7 dias)', '=IFERROR(TEXTJOIN(", ",TRUE,FILTER(Medicamentos!B2:B&" ("&Medicamentos!N2:N&" dias)",Medicamentos!N2:N<>"",Medicamentos!N2:N<=7,Medicamentos!P2:P="Sim")),"Nenhum")'],
    ['', ''],
    ['❤️ Última pressão', '=IFERROR(INDEX(SORT(FILTER({Medicoes!A2:A,TEXT(Medicoes!A2:A,"dd/mm hh:mm")&" — "&Medicoes!C2:C&" x "&Medicoes!D2:D&" ("&Medicoes!H2:H&")"},Medicoes!B2:B="Pressão"),1,FALSE),1,2),"-")'],
    ['❤️ Média da pressão (7 dias)', `=IFERROR(ROUND(AVERAGEIFS(Medicoes!C2:C,Medicoes!B2:B,"Pressão",Medicoes!A2:A,${hoje7}))&" x "&ROUND(AVERAGEIFS(Medicoes!D2:D,Medicoes!B2:B,"Pressão",Medicoes!A2:A,${hoje7})),"-")`],
    ['🩸 Última glicose', '=IFERROR(INDEX(SORT(FILTER({Medicoes!A2:A,TEXT(Medicoes!A2:A,"dd/mm hh:mm")&" — "&Medicoes!F2:F&" mg/dL, "&Medicoes!G2:G&" ("&Medicoes!H2:H&")"},Medicoes!B2:B="Glicose"),1,FALSE),1,2),"-")'],
    ['🩸 Média da glicose em jejum (7 dias)', `=IFERROR(ROUND(AVERAGEIFS(Medicoes!F2:F,Medicoes!B2:B,"Glicose",Medicoes!G2:G,"Em jejum",Medicoes!A2:A,${hoje7})),"-")`],
    ['⚠️ Medidas fora do normal (30 dias)', '=COUNTIFS(Medicoes!A2:A,">="&(TODAY()-29),Medicoes!H2:H,"<>Normal",Medicoes!B2:B,"<>")'],
    ['', ''],
    ['📅 Próximo compromisso', '=IFERROR(INDEX(SORT(FILTER({Consultas!B2:B,TEXT(Consultas!B2:B,"dd/mm/yyyy hh:mm")&" — "&Consultas!C2:C&": "&Consultas!E2:E&" • "&Consultas!G2:G},Consultas!B2:B>=NOW(),Consultas!I2:I="Agendada"),1,TRUE),1,2),"Nenhum")']
  ];
  sh.getRange(1, 1, linhas.length, 2).setValues(linhas);
  sh.getRange('A1:B1').setFontSize(16).setFontWeight('bold').setFontColor('#0f766e');
  sh.getRange('A4:A' + linhas.length).setFontWeight('bold'); sh.getRange('B4').setNumberFormat('0%'); sh.getRange('B2').setNumberFormat('dd/mm/yyyy hh:mm');
  sh.getRange('B4:B' + linhas.length).setFontSize(12).setWrap(true);
}
function montarLeiame() {
  const sh = SpreadsheetApp.getActive().getSheetByName(ABA.leia) || SpreadsheetApp.getActive().insertSheet(ABA.leia);
  sh.clear(); sh.setColumnWidth(1, 900);
  const t = [
    'COMO USAR ESTA PLANILHA',
    '• Medicamentos: a família pode cadastrar e editar remédios aqui. O app do celular puxa as mudanças sozinho (a cada abertura e a cada 10 min).',
    '• Horários: escreva como 08:00, 20:00 (separados por vírgula).',
    '• Estoque: depois de comprar, conte os comprimidos e escreva em "Estoque contado". A data da contagem é preenchida sozinha. O estoque atual desconta cada dose tomada.',
    '• Ativo: Sim / Suspenso / Excluído. Não apague linhas de remédios, use "Excluído".',
    '• Doses e Medições: são preenchidas pelo app. Não edite.',
    '• Consultas: pode cadastrar aqui ou no app. Cada consulta vira evento na Google Agenda, com convite para quem tem e-mail na aba Família.',
    '• Família: cadastre cada filho. Em "Receber" escolha Tudo, Só alertas, Só boletim ou Nada.',
    '  – Notificação no celular (recomendado, grátis): instale o app "ntfy" (Android/iPhone), toque em + e assine o tópico da coluna "Tópico ntfy para assinar".',
    '  – E-mail: chega pelo Gmail (até 100 por dia na conta grátis).',
    '  – Telegram: crie um grupo, adicione o robô da família e use o menu "Conectar grupo do Telegram". Grátis e oficial.',
    '• Alertas automáticos: remédio não confirmado em 1 hora, medida fora do normal, remédio acabando, véspera de consulta, boletim diário.',
    '• Mantenha o tópico ntfy só entre a família: quem souber o nome do tópico consegue ler os avisos.'
  ];
  sh.getRange(1, 1, t.length, 1).setValues(t.map(x => [x])).setWrap(true);
  sh.getRange('A1').setFontWeight('bold').setFontSize(14).setFontColor('#0f766e');
}
function instalarGatilhos() {
  for (const g of ScriptApp.getProjectTriggers()) if (['verificar', 'boletimDiario', 'aoEditar'].includes(g.getHandlerFunction())) ScriptApp.deleteTrigger(g);
  ScriptApp.newTrigger('verificar').timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger('boletimDiario').timeBased().atHour(Number(P().BOLETIM_HORA) || 21).nearMinute(0).everyDays(1).inTimezone(TZ).create();
  ScriptApp.newTrigger('aoEditar').forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
}
function mostrarAcesso() {
  const p = P(); const url = ScriptApp.getService().getUrl();
  SpreadsheetApp.getUi().alert('Dados para o app',
    `Código de acesso (cole no app em Ajustes > Planilha):\n${p.TOKEN}\n\n` +
    `Endereço do app da Web:\n${p.WEBAPP_URL || url || '(ainda não implantado: Implantar > Nova implantação > App da Web)'}\n\n` +
    `Tópico de notificação (ntfy) da família:\n${p.NTFY_TOPICO}-tudo  |  -alertas  |  -boletim\n\n` +
    'Nunca publique o código nem o tópico em grupos abertos.', SpreadsheetApp.getUi().ButtonSet.OK);
}

/* ===================== API DO APP ===================== */

function doGet() { return saida({ ok: true, app: 'Agenda Médica Familiar', dica: 'Use POST a partir do app.' }); }
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
    const req = JSON.parse(e.postData.contents || '{}'), p = P();
    if (!p.TOKEN || req.token !== p.TOKEN) return saida({ ok: false, error: 'código de acesso inválido' });
    if (req.action === 'ping') return saida({ ok: true, paciente: p.NOME_PACIENTE });
    if (req.action === 'pull') return saida({ ok: true, meds: lerMeds(), appts: lerConsultas(), telegram: p.TELEGRAM_BOT_TOKEN && p.TELEGRAM_GRUPO ? { k: p.TELEGRAM_BOT_TOKEN, c: p.TELEGRAM_GRUPO, n: p.TELEGRAM_GRUPO_NOME || '', b: p.TELEGRAM_BOT_USER || '' } : null });
    if (req.action === 'push') {
      const done = [];
      for (const it of (req.items || [])) {
        try { tratarItem(it); } catch (err) { registrarAviso('erro', `Falha ao gravar ${it.type}: ${err}`, '', String(err.stack || err)); }
        done.push(it.qid); // marca como recebido mesmo com erro, para não travar a fila (o erro fica na aba Avisos)
      }
      SpreadsheetApp.flush();
      return saida({ ok: true, done });
    }
    return saida({ ok: false, error: 'ação desconhecida' });
  } catch (err) {
    return saida({ ok: false, error: String(err) });
  } finally { try { lock.releaseLock(); } catch (e) {} }
}
function saida(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function tratarItem(it) {
  const d = it.data || {};
  if (it.type === 'dose') return gravarDose(d);
  if (it.type === 'vital') return gravarMedicao(d);
  if (it.type === 'vitalDel') return apagarPorId(ABA.med, 10, d.id);
  if (it.type === 'med') return gravarMed(d);
  if (it.type === 'appt') return gravarConsulta(d);
  if (it.type === 'cfgTelegram') { // configuração do Telegram feita no celular
    const pr = PropertiesService.getScriptProperties();
    if (d.k && d.c) pr.setProperties({ TELEGRAM_BOT_TOKEN: d.k, TELEGRAM_GRUPO: String(d.c), TELEGRAM_GRUPO_NOME: d.n || '', TELEGRAM_BOT_USER: d.b || '' });
    else ['TELEGRAM_GRUPO', 'TELEGRAM_GRUPO_NOME'].forEach(k => pr.deleteProperty(k));
    return;
  }
  if (it.type === 'notify') {
    const tipo = d.level === 'urgente' ? 'urgente' : d.level === 'alerta' ? 'alerta' : d.kind === 'boletim' ? 'boletim' : 'normal';
    return avisarFamilia(d.text, tipo);
  }
}

function gravarDose(d) {
  const sh = folha(ABA.doses), linha = acharLinha(sh, 9, d.id);
  const antes = linha ? sh.getRange(linha, 5).getValue() : '';
  const sit = d.status === 'tomado' ? (d.late || antes === 'Não confirmado' ? 'Tomado (atrasado)' : 'Tomado') : 'Desfeito';
  const vals = [[dataLocal(d.date), d.time, d.medName, d.dose, sit, d.takenAt ? new Date(d.takenAt) : '', d.origin || 'App', d.medId, d.id]];
  if (linha) sh.getRange(linha, 1, 1, 9).setValues(vals); else sh.appendRow(vals[0]);
  if (antes === 'Não confirmado' && d.status === 'tomado')
    avisarFamilia(`✅ ${P().NOME_PACIENTE} confirmou agora o ${d.medName} ${d.dose} das ${d.time} (estava sem confirmação).`, 'alerta');
}
function gravarMedicao(d) {
  const sh = folha(ABA.med); if (acharLinha(sh, 10, d.id)) return;
  const pres = d.type === 'pressao';
  sh.appendRow([new Date(d.at), pres ? 'Pressão' : 'Glicose', pres ? d.sis : '', pres ? d.dia : '', pres ? (d.pulso || '') : '', pres ? '' : d.val, pres ? '' : d.context, d.label || '', d.origin || 'App', d.id]);
  if (d.level === 'alerta' || d.level === 'urgente') {
    const p = P(), quando = Utilities.formatDate(new Date(d.at), TZ, 'dd/MM HH:mm');
    const txt = pres
      ? `${d.level === 'urgente' ? '🚨' : '⚠️'} ${p.NOME_PACIENTE}: pressão ${d.sis}x${d.dia}${d.pulso ? ', pulso ' + d.pulso : ''} — ${d.label} (${quando}).`
      : `${d.level === 'urgente' ? '🚨' : '⚠️'} ${p.NOME_PACIENTE}: glicose ${d.val} mg/dL (${d.context}) — ${d.label} (${quando}).`;
    avisarFamilia(txt + (d.level === 'urgente' ? ' Ligue para ela agora. Se houver sintomas graves: SAMU 192.' : ''), d.level);
  }
}
function gravarMed(m) {
  const sh = folha(ABA.meds); let linha = acharLinha(sh, 1, m.id);
  if (!linha) { linha = Math.max(sh.getLastRow(), 1) + 1; }
  const ativo = m.deleted ? 'Excluído' : m.active === false ? 'Suspenso' : 'Sim';
  sh.getRange(linha, 1, 1, 11).setValues([[m.id, m.name, m.dose, (m.times || []).join(', '), m.instr || '', m.specialty || '', m.doctor || '', m.crm || '',
    m.perDose || 1, m.stockCount == null ? '' : m.stockCount, m.stockDate ? new Date(m.stockDate) : '']]);
  sh.getRange(linha, 15, 1, 3).setValues([[m.recipeValid ? dataLocal(m.recipeValid) : '', ativo, m.updatedAt || new Date().toISOString()]]);
  sincronizarRemedioAgenda(linha);
}
function gravarConsulta(a) {
  const sh = folha(ABA.cons); let linha = acharLinha(sh, 1, a.id);
  if (!linha) linha = Math.max(sh.getLastRow(), 1) + 1;
  sh.getRange(linha, 1, 1, 10).setValues([[a.id, dataHoraLocal(a.date), a.type || 'Consulta', a.specialty || '', a.title || '', a.doctor || '', a.location || '', a.prep || '',
    a.deleted ? 'Excluída' : (a.status || 'Agendada'), a.updatedAt || new Date().toISOString()]]);
  sincronizarConsultaAgenda(linha);
}

function lerMeds() {
  const sh = folha(ABA.meds), n = sh.getLastRow() - 1; if (n < 1) return [];
  const v = sh.getRange(2, 1, n, 17).getValues(), dv = sh.getRange(2, 1, n, 17).getDisplayValues();
  return v.map((r, i) => ({
    id: String(r[0]), name: String(r[1]), dose: String(r[2]), times: horarios(dv[i][3]), instr: String(r[4]), specialty: String(r[5]),
    doctor: String(r[6]), crm: String(r[7]), perDose: Number(r[8]) || 1, stockCount: r[9] === '' ? null : Number(r[9]),
    stockDate: r[10] instanceof Date ? r[10].toISOString() : null, recipeValid: r[14] instanceof Date ? Utilities.formatDate(r[14], TZ, 'yyyy-MM-dd') : '',
    active: r[15] === 'Sim' || r[15] === '', deleted: r[15] === 'Excluído', updatedAt: String(r[16] || '')
  })).filter(m => m.id && m.name && m.times.length);
}
function lerConsultas() {
  const sh = folha(ABA.cons), n = sh.getLastRow() - 1; if (n < 1) return [];
  return sh.getRange(2, 1, n, 10).getValues().filter(r => r[0] && r[1] instanceof Date).map(r => ({
    id: String(r[0]), date: Utilities.formatDate(r[1], TZ, "yyyy-MM-dd'T'HH:mm"), type: String(r[2]), specialty: String(r[3]), title: String(r[4]),
    doctor: String(r[5]), location: String(r[6]), prep: String(r[7]), status: r[8] === 'Excluída' ? 'Cancelada' : String(r[8] || 'Agendada'),
    deleted: r[8] === 'Excluída', updatedAt: String(r[9] || '')
  }));
}

/* Edição feita pela família direto na planilha */
function aoEditar(e) {
  if (!e || !e.range) return;
  const sh = e.range.getSheet(), nome = sh.getName(), r0 = e.range.getRow(), c0 = e.range.getColumn();
  if (r0 < 2 || (nome !== ABA.meds && nome !== ABA.cons)) return;
  const colAtual = nome === ABA.meds ? 17 : 10, agora = new Date().toISOString();
  for (let r = r0; r < r0 + e.range.getNumRows(); r++) {
    if (!sh.getRange(r, 2).getValue()) continue;
    if (!sh.getRange(r, 1).getValue()) sh.getRange(r, 1).setValue((nome === ABA.meds ? 'm_' : 'a_') + aleatorio(8).toLowerCase());
    if (nome === ABA.meds) {
      if (c0 <= 10 && c0 + e.range.getNumColumns() - 1 >= 10) sh.getRange(r, 11).setValue(new Date());
      if (!sh.getRange(r, 16).getValue()) sh.getRange(r, 16).setValue('Sim');
      if (!sh.getRange(r, 9).getValue()) sh.getRange(r, 9).setValue(1);
      const h = horarios(sh.getRange(r, 4).getDisplayValue()); if (h.length) sh.getRange(r, 4).setNumberFormat('@').setValue(h.join(', '));
    } else if (!sh.getRange(r, 9).getValue()) sh.getRange(r, 9).setValue('Agendada');
    sh.getRange(r, colAtual).setNumberFormat('@').setValue(agora);
    try { nome === ABA.meds ? sincronizarRemedioAgenda(r) : sincronizarConsultaAgenda(r); } catch (err) { registrarAviso('erro', 'Agenda: ' + err, '', ''); }
  }
}

/* ===================== CONFERÊNCIAS AUTOMÁTICAS (a cada 30 min) ===================== */

function verificar() {
  const p = P(), agora = new Date(), hoje = Utilities.formatDate(agora, TZ, 'yyyy-MM-dd'), minAgora = agora.getHours() * 60 + agora.getMinutes();
  const limite = Number(p.MINUTOS_ATE_ALERTA_DE_ESQUECIMENTO) || 60;
  const sd = folha(ABA.doses), ids = new Set(sd.getLastRow() > 1 ? sd.getRange(2, 9, sd.getLastRow() - 1, 1).getValues().map(r => String(r[0])) : []);
  const esquecidos = [];
  for (const m of lerMeds()) {
    if (!m.active || m.deleted) continue;
    for (const t of m.times) {
      const mt = minutos(t), id = idDose(m.id, hoje, t);
      if (minAgora >= mt + limite && minAgora <= mt + limite + 240 && !ids.has(id)) {
        sd.appendRow([dataLocal(hoje), t, m.name, m.dose, 'Não confirmado', '', 'Conferência automática', m.id, id]);
        esquecidos.push(`${m.name} ${m.dose} (${t})`);
      }
    }
  }
  if (esquecidos.length)
    avisarFamilia(`⏰ ${p.NOME_PACIENTE} ainda não confirmou: ${esquecidos.join(', ')}. Vale ligar para lembrar. (Se o celular dela estiver sem internet, a confirmação pode chegar depois.)`, 'alerta');

  // Véspera de consulta/exame (a partir das 18h)
  if (agora.getHours() >= 18) {
    const sc = folha(ABA.cons), n = sc.getLastRow() - 1;
    if (n > 0) {
      const amanha = Utilities.formatDate(new Date(agora.getTime() + 864e5), TZ, 'yyyy-MM-dd'), v = sc.getRange(2, 1, n, 12).getValues();
      v.forEach((r, i) => {
        if (!(r[1] instanceof Date) || r[8] !== 'Agendada' || Utilities.formatDate(r[1], TZ, 'yyyy-MM-dd') !== amanha || r[11] === hoje) return;
        avisarFamilia(`📅 Amanhã às ${Utilities.formatDate(r[1], TZ, 'HH:mm')}: ${r[2]} — ${r[4]}${r[6] ? ' • ' + r[6] : ''}${r[7] ? `\n⚠️ Preparo: ${r[7]}` : ''}\nQuem vai acompanhar ${p.NOME_PACIENTE}?`, 'alerta');
        sc.getRange(i + 2, 12).setNumberFormat('@').setValue(hoje);
      });
    }
  }

  // Estoque acabando (avisa no máximo a cada 3 dias por remédio)
  const sm = folha(ABA.meds), nm = sm.getLastRow() - 1;
  if (nm > 0) {
    const v = sm.getRange(2, 1, nm, 19).getValues();
    v.forEach((r, i) => {
      const dias = r[13], ultimo = r[18] instanceof Date ? r[18] : null;
      if (r[15] !== 'Sim' || dias === '' || dias > 7 || (ultimo && agora - ultimo < 3 * 864e5)) return;
      avisarFamilia(`🛒 Comprar ${r[1]} ${r[2]}: restam cerca de ${dias} dia(s) (${r[12]} comprimidos). Depois de comprar, atualize "Estoque contado" na planilha.`, 'alerta');
      sm.getRange(i + 2, 19).setValue(agora);
    });
  }
}

function boletimDiario() {
  const p = P(), hoje = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), L = [`📋 Boletim de ${Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy')} — ${p.NOME_PACIENTE}`, ''];
  const sd = folha(ABA.doses), dv = sd.getLastRow() > 1 ? sd.getRange(2, 1, sd.getLastRow() - 1, 9).getValues() : [];
  const reg = {}; dv.forEach(r => { if (r[0] instanceof Date && Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd') === hoje) reg[r[8]] = r; });
  let ok = 0, tot = 0; const lin = [];
  for (const m of lerMeds()) {
    if (!m.active || m.deleted) continue;
    for (const t of m.times) {
      tot++; const r = reg[idDose(m.id, hoje, t)], tomado = r && String(r[4]).indexOf('Tomado') === 0; if (tomado) ok++;
      lin.push(`${tomado ? '✅' : '❌'} ${t} ${m.name} ${m.dose}${tomado ? ' (às ' + Utilities.formatDate(r[5], TZ, 'HH:mm') + ')' : ''}`);
    }
  }
  L.push(`💊 Remédios: ${ok} de ${tot}`, ...lin, '');
  const sv = folha(ABA.med), vv = sv.getLastRow() > 1 ? sv.getRange(2, 1, sv.getLastRow() - 1, 8).getValues().filter(r => r[0] instanceof Date && Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd') === hoje) : [];
  const pres = vv.filter(r => r[1] === 'Pressão'), gli = vv.filter(r => r[1] === 'Glicose');
  L.push(pres.length ? '❤️ Pressão: ' + pres.map(r => `${r[2]}x${r[3]} às ${Utilities.formatDate(r[0], TZ, 'HH:mm')} (${r[7]})`).join('; ') : '❤️ Pressão: não medida hoje');
  L.push(gli.length ? '🩸 Glicose: ' + gli.map(r => `${r[5]} ${String(r[6]).toLowerCase()} (${r[7]})`).join('; ') : '🩸 Glicose: não medida hoje');
  const sm = folha(ABA.meds); if (sm.getLastRow() > 1) {
    const low = sm.getRange(2, 1, sm.getLastRow() - 1, 16).getValues().filter(r => r[15] === 'Sim' && r[13] !== '' && r[13] <= 7).map(r => `${r[1]} (${r[13]} dias)`);
    if (low.length) L.push('', '🛒 Comprar: ' + low.join(', '));
  }
  avisarFamilia(L.join('\n'), 'boletim');
}

/* ===================== AVISOS PARA A FAMÍLIA ===================== */

/** tipo: urgente | alerta | boletim | normal */
function avisarFamilia(texto, tipo) {
  const p = P(), canais = [], erros = [], limpo = String(texto).replace(/\*/g, '');
  const quer = rec => rec !== 'Nada' && (rec === 'Tudo' || tipo === 'urgente' || (rec === 'Só alertas' && tipo === 'alerta') || (rec === 'Só boletim' && tipo === 'boletim'));
  const fam = familia().filter(f => quer(f.receber));
  const titulo = { urgente: '🚨 URGENTE', alerta: '⚠️ Alerta', boletim: '📋 Boletim do dia', normal: '💊 Agenda Médica' }[tipo] + ' — ' + p.NOME_PACIENTE;

  // 1) Notificação push gratuita (app ntfy): cada filho assina o tópico da coluna F da aba Família
  if (p.NTFY_TOPICO) {
    const topicos = { urgente: ['tudo', 'alertas', 'boletim'], alerta: ['tudo', 'alertas'], boletim: ['tudo', 'boletim'], normal: ['tudo'] }[tipo];
    const prio = { urgente: 5, alerta: 4, boletim: 3, normal: 2 }[tipo];
    for (const s of topicos) {
      try {
        UrlFetchApp.fetch(p.NTFY_SERVIDOR.replace(/\/$/, ''), { method: 'post', contentType: 'application/json', muteHttpExceptions: false,
          payload: JSON.stringify({ topic: `${p.NTFY_TOPICO}-${s}`, title: titulo, message: limpo, priority: prio, tags: tipo === 'urgente' ? ['rotating_light'] : tipo === 'alerta' ? ['warning'] : ['pill'] }) });
      } catch (err) { erros.push('ntfy: ' + err); }
    }
    canais.push('ntfy');
  }
  // 2) E-mail
  const emails = fam.map(f => f.email).filter(Boolean);
  if (emails.length) {
    try { MailApp.sendEmail({ to: emails.join(','), subject: titulo, body: limpo + '\n\n— Agenda Médica Familiar' }); canais.push(`e-mail (${emails.length})`); }
    catch (err) { erros.push('e-mail: ' + err); }
  }
  // 3) Telegram: grupo da família (recomendado) e/ou conversa individual com cada filho
  if (p.TELEGRAM_BOT_TOKEN) {
    const tg = (chat, quem) => {
      try { telegram(p, 'sendMessage', { chat_id: chat, text: titulo + '\n\n' + limpo, disable_notification: tipo === 'normal' }); canais.push('telegram:' + quem); }
      catch (err) { erros.push('telegram ' + quem + ': ' + err); }
    };
    if (p.TELEGRAM_GRUPO && quer(p.TELEGRAM_GRUPO_RECEBE || 'Tudo')) tg(p.TELEGRAM_GRUPO, 'grupo');
    for (const f of fam.filter(x => x.telegram)) tg(f.telegram, f.nome);
  }
  // 4) Grupo de WhatsApp via API (opcional, não oficial)
  if (p.WHATSAPP_PROVEDOR && p.WHATSAPP_PROVEDOR !== 'nenhum') {
    try { enviarWhatsApp(p, `*${titulo}*\n\n${texto}`); canais.push('whatsapp'); } catch (err) { erros.push('whatsapp: ' + err); }
  }
  registrarAviso(tipo, limpo, canais.join(', '), erros.join(' | '));
}
function enviarWhatsApp(p, texto) {
  if (p.WHATSAPP_PROVEDOR === 'evolution') {
    UrlFetchApp.fetch(`${p.EVOLUTION_URL.replace(/\/$/, '')}/message/sendText/${encodeURIComponent(p.EVOLUTION_INSTANCIA)}`, {
      method: 'post', contentType: 'application/json', headers: { apikey: p.EVOLUTION_APIKEY }, payload: JSON.stringify({ number: idGrupoEvolution(p.WHATSAPP_GRUPO), text: texto }) });
  } else if (p.WHATSAPP_PROVEDOR === 'zapi') {
    UrlFetchApp.fetch(`https://api.z-api.io/instances/${p.ZAPI_INSTANCIA}/token/${p.ZAPI_TOKEN}/send-text`, {
      method: 'post', contentType: 'application/json', headers: { 'Client-Token': p.ZAPI_CLIENT_TOKEN }, payload: JSON.stringify({ phone: idGrupoZapi(p.WHATSAPP_GRUPO), message: texto }) });
  }
}
// Z-API usa o formato 120363...-group; Evolution usa 120363...@g.us. Aceita qualquer um dos dois na propriedade.
function idGrupoZapi(id) { return String(id).trim().replace(/@g\.us$/, '').replace(/-group$/, '') + '-group'; }
function idGrupoEvolution(id) { return String(id).trim().replace(/-group$/, '').replace(/@g\.us$/, '') + '@g.us'; }

/** Lista os grupos em que o número conectado à API participa, para copiar o ID certo para WHATSAPP_GRUPO. */
function descobrirGrupoWhatsApp() {
  const p = P(), ui = SpreadsheetApp.getUi(); let grupos = [];
  try {
    if (p.WHATSAPP_PROVEDOR === 'evolution') {
      const r = UrlFetchApp.fetch(`${p.EVOLUTION_URL.replace(/\/$/, '')}/group/fetchAllGroups/${encodeURIComponent(p.EVOLUTION_INSTANCIA)}?getParticipants=false`, { headers: { apikey: p.EVOLUTION_APIKEY } });
      grupos = JSON.parse(r.getContentText()).map(g => ({ nome: g.subject, id: g.id }));
    } else if (p.WHATSAPP_PROVEDOR === 'zapi') {
      const r = UrlFetchApp.fetch(`https://api.z-api.io/instances/${p.ZAPI_INSTANCIA}/token/${p.ZAPI_TOKEN}/chats?page=1&pageSize=200`, { headers: { 'Client-Token': p.ZAPI_CLIENT_TOKEN } });
      grupos = JSON.parse(r.getContentText()).filter(c => c.isGroup || /-group$/.test(c.phone || '')).map(c => ({ nome: c.name, id: c.phone }));
    } else { ui.alert('Primeiro preencha WHATSAPP_PROVEDOR (evolution ou zapi) e as chaves nas Propriedades do script.'); return; }
  } catch (err) { ui.alert('Não consegui listar os grupos: ' + err + '\nConfira se o número está conectado (QR Code lido) e as chaves.'); return; }
  if (!grupos.length) { ui.alert('Nenhum grupo encontrado. O número da API precisa ter sido adicionado ao grupo da família.'); return; }
  const lista = grupos.slice(0, 40).map((g, i) => `${i + 1}. ${g.nome || '(sem nome)'}`).join('\n');
  const r = ui.prompt('Grupos encontrados', lista + '\n\nDigite o NÚMERO do grupo da família:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const g = grupos[Number(r.getResponseText().trim()) - 1]; if (!g) { ui.alert('Número inválido.'); return; }
  PropertiesService.getScriptProperties().setProperty('WHATSAPP_GRUPO', g.id);
  avisarFamilia(`✅ Agenda Médica de ${p.NOME_PACIENTE} conectada a este grupo. Os avisos vão chegar por aqui.`, 'normal');
  ui.alert(`Pronto! Grupo "${g.nome}" configurado e mensagem de teste enviada.`);
}

function familia() {
  const sh = folha(ABA.fam), n = sh.getLastRow() - 1; if (n < 1) return [];
  return sh.getRange(2, 1, n, 5).getValues().filter(r => r[0] && !String(r[0]).startsWith('(')).map(r => ({ nome: String(r[0]), receber: String(r[2] || 'Tudo'), email: String(r[3]).trim(), telegram: String(r[4]).trim() }));
}
function registrarAviso(tipo, msg, canais, erros) {
  const sh = folha(ABA.avisos); sh.appendRow([new Date(), tipo, msg, canais, erros]);
  if (sh.getLastRow() > 2000) sh.deleteRows(2, 500);
}
function testarAvisos() {
  avisarFamilia(`Teste da Agenda Médica de ${P().NOME_PACIENTE}. Se você recebeu, está tudo certo! 👍`, 'urgente');
  SpreadsheetApp.getUi().alert('Teste enviado. Confira a aba "Avisos" para ver por quais canais saiu e se houve erro.');
}
function telegram(p, metodo, dados) {
  const r = UrlFetchApp.fetch(`https://api.telegram.org/bot${p.TELEGRAM_BOT_TOKEN}/${metodo}`, { method: 'post', contentType: 'application/json', payload: JSON.stringify(dados || {}), muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText()); if (!j.ok) throw new Error(j.description || 'erro no Telegram'); return j.result;
}
/** Acha o grupo onde o robô foi adicionado (e conversas individuais) e salva o ID do grupo escolhido. */
function descobrirTelegram() {
  const ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties(); let p = P();
  if (!p.TELEGRAM_BOT_TOKEN) {
    const r = ui.prompt('Token do robô', 'Cole o token que o @BotFather entregou (parece 123456789:AAH...):', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK || !r.getResponseText().trim()) return;
    props.setProperty('TELEGRAM_BOT_TOKEN', r.getResponseText().trim()); p = P();
  }
  let bot, ups;
  try { bot = telegram(p, 'getMe'); ups = telegram(p, 'getUpdates', { allowed_updates: ['message', 'my_chat_member'] }); }
  catch (err) { ui.alert('Token inválido ou sem internet: ' + err); return; }
  const chats = {};
  ups.forEach(u => { const c = (u.message || u.my_chat_member || {}).chat; if (c) chats[c.id] = c; });
  const lista = Object.values(chats);
  const grupos = lista.filter(c => c.type === 'group' || c.type === 'supergroup'), pessoas = lista.filter(c => c.type === 'private');
  if (!grupos.length) {
    ui.alert(`Ainda não vi nenhum grupo.\n\n1. Adicione o robô @${bot.username} ao grupo da família (no celular, abra https://t.me/${bot.username}?startgroup=agenda).\n2. No grupo, envie a mensagem: /start@${bot.username}\n3. Volte aqui e rode este menu de novo.` +
      (pessoas.length ? `\n\nConversas individuais encontradas (coluna "Telegram (ID)" da aba Familia):\n` + pessoas.map(c => `${[c.first_name, c.last_name].filter(Boolean).join(' ')}: ${c.id}`).join('\n') : ''));
    return;
  }
  const r = ui.prompt('Grupos do Telegram', grupos.map((g, i) => `${i + 1}. ${g.title}`).join('\n') + '\n\nDigite o NÚMERO do grupo da família:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const g = grupos[Number(r.getResponseText().trim()) - 1]; if (!g) { ui.alert('Número inválido.'); return; }
  props.setProperties({ TELEGRAM_GRUPO: String(g.id), TELEGRAM_GRUPO_NOME: g.title || '', TELEGRAM_BOT_USER: bot.username || '' });
  telegram(P(), 'sendMessage', { chat_id: g.id, text: `✅ Agenda Médica de ${p.NOME_PACIENTE} conectada!\nOs avisos de remédios, medidas e consultas vão chegar aqui.` });
  ui.alert(`Pronto! Grupo "${g.title}" conectado. Confira a mensagem de teste no Telegram.\nO celular da paciente recebe esta configuração sozinho na próxima sincronização (ou pelo link de "Conectar celular").` +
    (pessoas.length ? `\n\n(Conversas individuais, se quiser usar na aba Familia:\n` + pessoas.map(c => `${c.first_name || ''}: ${c.id}`).join('\n') + ')' : ''));
}

/* ===================== GOOGLE AGENDA ===================== */

function agenda() { const id = P().AGENDA_ID; return id ? CalendarApp.getCalendarById(id) : CalendarApp.getDefaultCalendar(); }
function sincronizarRemedioAgenda(linha) {
  const p = P(); if (p.LEMBRETES_REMEDIOS_NA_AGENDA !== 'sim') return;
  const sh = folha(ABA.meds), r = sh.getRange(linha, 1, 1, 18).getValues()[0], times = horarios(sh.getRange(linha, 4).getDisplayValue());
  const assin = [r[1], r[2], times.join(','), r[15], r[4]].join('|'), guardado = String(r[17] || ''), [assinAnt, idsAnt] = guardado.split('§');
  if (assinAnt === assin) return; // nada mudou de horário/nome: não recria
  const cal = agenda();
  (idsAnt || '').split(',').filter(Boolean).forEach(id => { try { cal.getEventSeriesById(id).deleteEventSeries(); } catch (e) {} });
  const novos = [];
  if (r[15] === 'Sim' && r[1]) for (const t of times) {
    const ini = new Date(); const [h, m] = t.split(':').map(Number); ini.setHours(h, m, 0, 0);
    const s = cal.createEventSeries(`💊 ${r[1]} ${r[2]} — ${p.NOME_PACIENTE}`, ini, new Date(ini.getTime() + 15 * 60000), CalendarApp.newRecurrence().addDailyRule(), { description: String(r[4] || '') });
    s.removeAllReminders(); s.addPopupReminder(0); novos.push(s.getId());
  }
  sh.getRange(linha, 18).setValue(assin + '§' + novos.join(','));
}
function sincronizarConsultaAgenda(linha) {
  const p = P(), sh = folha(ABA.cons), r = sh.getRange(linha, 1, 1, 11).getValues()[0], cal = agenda();
  let ev = null; if (r[10]) { try { ev = cal.getEventById(String(r[10])); } catch (e) {} }
  if (!(r[1] instanceof Date) || r[8] === 'Cancelada' || r[8] === 'Excluída') { if (ev) { try { ev.deleteEvent(); } catch (e) {} sh.getRange(linha, 11).setValue(''); } return; }
  const titulo = `📅 ${r[2]}: ${r[4]} — ${p.NOME_PACIENTE}`, fim = new Date(r[1].getTime() + 60 * 60000);
  const desc = [r[7] ? '⚠️ Preparo: ' + r[7] : '', r[5] ? 'Médico: ' + r[5] : '', r[3] ? 'Especialidade: ' + r[3] : ''].filter(Boolean).join('\n');
  if (ev) { ev.setTitle(titulo); ev.setTime(r[1], fim); ev.setLocation(String(r[6] || '')); ev.setDescription(desc); }
  else {
    const guests = p.CONVIDAR_FAMILIA_PARA_CONSULTAS === 'sim' ? familia().filter(f => f.email && f.receber !== 'Nada').map(f => f.email).join(',') : '';
    ev = cal.createEvent(titulo, r[1], fim, { location: String(r[6] || ''), description: desc, guests, sendInvites: !!guests });
    sh.getRange(linha, 11).setValue(ev.getId());
  }
  ev.removeAllReminders(); ev.addPopupReminder(24 * 60); ev.addPopupReminder(120);
}
function refazerAgenda() {
  const sm = folha(ABA.meds); for (let i = 2; i <= sm.getLastRow(); i++) { sm.getRange(i, 18).setValue(String(sm.getRange(i, 18).getValue()).replace(/^[^§]*/, 'x')); sincronizarRemedioAgenda(i); }
  const sc = folha(ABA.cons); for (let i = 2; i <= sc.getLastRow(); i++) sincronizarConsultaAgenda(i);
  SpreadsheetApp.getUi().alert('Lembretes refeitos na Google Agenda.');
}

/* ===================== UTILIDADES ===================== */

function folha(n) { const s = SpreadsheetApp.getActive().getSheetByName(n); if (!s) throw new Error('Aba ' + n + ' não existe. Rode "Configurar planilha".'); return s; }
function acharLinha(sh, col, id) {
  if (!id || sh.getLastRow() < 2) return 0;
  const f = sh.getRange(2, col, sh.getLastRow() - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findNext();
  return f ? f.getRow() : 0;
}
function apagarPorId(nome, col, id) { const sh = folha(nome), l = acharLinha(sh, col, id); if (l) sh.deleteRow(l); }
function dataLocal(s) { const m = String(s).match(/(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], m[2] - 1, +m[3]) : ''; }
function dataHoraLocal(s) { const m = String(s).match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : dataLocal(s); }
function horarios(txt) { return (String(txt).match(/\d{1,2}[:h]\d{2}/g) || []).map(t => { const [h, m] = t.split(/[:h]/); return ('0' + h).slice(-2) + ':' + m; }).filter((t, i, a) => a.indexOf(t) === i).sort(); }
function minutos(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }
function idDose(medId, dia, t) { return `d_${medId}_${dia.replace(/-/g, '')}_${t.replace(':', '')}`; }
function aleatorio(n) { const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)]; return s; }

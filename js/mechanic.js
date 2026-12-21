/* ============ Mecânico IA (assinatura) ============ */
// Contrato em docs/api.md. A chave e o prompt ficam no servidor; daqui vão a pergunta e um retrato enxuto do
// relatório, sem VIN nem GPS. A resposta entra por textContent: texto de modelo nunca vira HTML.
(() => {
  const MAX_SNAPSHOT = 24576, MAX_TURNS = 6;   // os mesmos tetos de api/_lib/limits.js
  let info = null, history = [], snapshot = null, asking = false, user = null;
  const size = v => new TextEncoder().encode(JSON.stringify(v)).length;

  function takeSnapshot(){
    const full = JSON.parse(JSON.stringify(pack('tudo'))), d = full.dados;
    const g = d.sensores?.gravacao;
    if (g) d.sensores.gravacao = { referencias: g.referencias, resumo: g.resumo };
    if (d.tensao) d.tensao = { unidade: d.tensao.unidade, resumo: d.tensao.resumo };
    if (d.ficha) delete d.ficha.pidsSuportados;
    // Ainda grande: sai primeiro o que menos ajuda a diagnosticar
    // Os códigos de falha ficam por último: são o que mais ajuda
    for (const drop of ['ficha', 'tensao', 'sensores', 'falhas']) if (size(full) > MAX_SNAPSHOT) delete d[drop];
    return cloud.redact(full);
  }

  function reset(){
    history = []; snapshot = null;
    $('aiLog').textContent = ''; $('aiErr').textContent = ''; $('aiQ').value = '';
  }
  function add(who, text){
    const p = document.createElement('p');
    p.className = 'aimsg ' + who;
    p.textContent = text;
    $('aiLog').append(p);
    p.scrollIntoView({ block: 'nearest' });
  }

  function render(){
    const s = cloud.state(), plan = !!info?.active, accepted = !!info?.termsAccepted;
    const ended = history.length > MAX_TURNS;
    $('aiLogin').hidden = !!s.user;
    $('aiOff').hidden = !(s.user && info && !info.enabled);
    $('aiNoPlan').hidden = !(info?.enabled && !plan);
    $('aiUserId').textContent = info?.userId || '';
    $('aiTerms').hidden = !(info?.enabled && plan && !accepted);
    $('aiChat').hidden = !(plan && accepted);
    $('aiForm').hidden = ended;
    $('aiNew').hidden = !history.length;
    $('aiLeft').textContent = plan && accepted
      ? Math.min(info.questionsLeft, info.dayLeft) + ' perguntas hoje · ' + info.questionsLeft + ' no mês' +
        (ended ? ' · comece uma nova conversa' : '') : '';
  }
  async function load(){
    render();
    if (!cloud.state().user) return;
    try { info = await cloud.ai('GET', 'ai'); $('aiErr').textContent = ''; }
    catch (e) { $('aiErr').textContent = e.status === 404 ? 'Este servidor ainda não tem o Mecânico IA.' : e.message; }
    render();
  }

  async function ask(question){
    if (asking || !question) return;
    asking = true; $('aiSend').disabled = true; $('aiErr').textContent = '';
    add('eu', question);
    $('aiWait').hidden = false;
    try {
      snapshot ??= takeSnapshot();   // a conversa toda fala da mesma leitura
      const r = await cloud.ai('POST', 'ai/ask', { question, snapshot, history: history.slice(-MAX_TURNS) });
      history.push({ role: 'user', text: question }, { role: 'assistant', text: r.answer.slice(0, 4000) });
      add('ia', r.answer + (r.truncated ? '\n\n(resposta cortada)' : ''));
      $('aiQ').value = '';
      info.questionsLeft = r.questionsLeft; info.dayLeft = Math.max(0, info.dayLeft - 1);
    } catch (e) {
      $('aiLog').lastChild?.remove();
      $('aiErr').textContent = e.message;
      if (e.code === 'ai_no_plan' || e.code === 'ai_terms' || e.code === 'ai_disabled') await load();
    } finally {
      asking = false; $('aiSend').disabled = false; $('aiWait').hidden = true; render();
    }
  }

  $('btnMechanic').onclick = () => { $('shareDlg').close(); $('aiDlg').showModal(); load(); };
  $('aiClose').onclick = () => $('aiDlg').close();
  $('aiLoginBtn').onclick = () => { $('aiDlg').close(); go('conta'); };
  $('aiAccept').onclick = async () => {
    try { await cloud.ai('PUT', 'ai/terms', { version: info.termsVersion }); await load(); }
    catch (e) { $('aiErr').textContent = e.message; }
  };
  $('aiCopyId').onclick = async () => { $('aiCopyId').textContent = await copyText(info.userId) ? 'Copiado' : 'Selecione e copie'; };
  $('aiForm').onsubmit = e => { e.preventDefault(); ask($('aiQ').value.trim()); };
  $('aiChips').onclick = e => { const b = e.target.closest('button'); if (b) ask(b.textContent); };
  $('aiNew').onclick = () => { reset(); render(); $('aiQ').focus(); };
  // Trocou de conta: nada da conversa anterior fica na tela
  addEventListener('cloud', () => {
    const id = cloud.state().user?.id || null;
    if (id === user) return;
    user = id; info = null; reset(); render();
  });
})();

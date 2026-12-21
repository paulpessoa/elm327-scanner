/* ============ Mecânico IA (assinatura ou chave própria) ============ */
// Contrato em docs/api.md. Na assinatura, chave, prompt e histórico ficam no servidor; com a chave própria
// (js/byok.js) o navegador fala direto com o provedor e a conversa fica só na memória. Nos dois caminhos saem
// antes o VIN e o GPS. Textos de modelo e do servidor entram por textContent: nunca viram HTML.
(() => {
  // Os mesmos tetos de api/_lib/limits.js
  const MAX_SNAPSHOT = 24576, MAX_TURNS = 6, MAX_QUESTIONS = 10, MAX_TOKENS = 12000;
  const PLANS = { monthly: 'Mensal', semiannual: 'Semestral', annual: 'Anual' };
  let info = null, user = null, checked = false, checking = false, mode = 'sub', asking = false;
  // Uma conversa por caminho. Começar outra troca o objeto: resposta atrasada da antiga é ignorada
  const fresh = () => ({ id: null, log: [], n: 0, data: null, pending: null });
  let chats = { sub: fresh(), own: fresh() };
  const size = v => new TextEncoder().encode(JSON.stringify(v)).length;
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const err = text => { $('aiErr').textContent = text; };

  function takeSnapshot(){
    const full = JSON.parse(JSON.stringify(pack('tudo'))), d = full.dados;
    const g = d.sensores?.gravacao;
    if (g) d.sensores.gravacao = { referencias: g.referencias, resumo: g.resumo };
    if (d.tensao) d.tensao = { unidade: d.tensao.unidade, resumo: d.tensao.resumo };
    if (d.ficha) delete d.ficha.pidsSuportados;
    // Ainda grande: sai primeiro o que menos ajuda a diagnosticar
    // Os códigos de falha ficam por último: são o que mais ajuda
    for (const drop of ['ficha', 'tensao', 'sensores', 'falhas']) if (size(full) > MAX_SNAPSHOT) delete d[drop];
    return cloud.aiScrub(full);
  }

  /* ---- Tela ---- */
  const savedKey = () => { const k = byok.get(); return k && k.owner === user ? k : null; };
  const canAsk = () => mode === 'own' ? !!savedKey() : !!(info?.enabled && info.active && info.termsAccepted);
  function add(who, text){
    const p = el('p', { className: 'aimsg ' + who, textContent: text });
    $('aiLog').append(p);
    p.scrollIntoView({ block: 'nearest' });
  }
  function drawLog(){
    const c = chats[mode];
    $('aiLog').textContent = '';
    for (const m of c.log) add(m.role === 'user' ? 'eu' : 'ia', m.text);
    if (c.pending) add('eu', c.pending);
  }
  function render(){
    const sub = mode === 'sub', c = chats[mode], full = sub && c.n >= MAX_QUESTIONS, can = canAsk();
    for (const b of $('aiModes').children) b.setAttribute('aria-pressed', b.dataset.mode === mode);
    $('aiOff').hidden = !(sub && info && !info.enabled);
    $('aiTerms').hidden = !(sub && info?.enabled && info.active && !info.termsAccepted);
    $('aiOwn').hidden = sub;
    $('aiChat').hidden = !(can || c.log.length || c.pending);
    $('aiMem').hidden = sub;
    $('aiForm').hidden = !can || full;
    $('aiNew').hidden = !c.log.length;
    $('aiWait').hidden = !c.pending;
    $('aiSend').disabled = asking;
    $('aiLeft').textContent = sub && can && info.questionsLeft != null
      ? Math.min(info.questionsLeft, info.dayLeft) + ' perguntas hoje · ' + info.questionsLeft + ' no mês' : '';
    if (full) $('aiLeft').textContent += ' · esta conversa está cheia, comece uma nova';
    $('aiPlans').hidden = !(sub && info && !info.active);
    $('aiHist').hidden = !(sub && $('aiList').childElementCount);
    $('aiPortal').hidden = !(sub && info?.portalUrl?.startsWith('https://'));
  }

  function drawPlans(){
    $('aiUserId').textContent = info?.userId || '';
    $('aiPortal').href = info?.portalUrl?.startsWith('https://') ? info.portalUrl : '';
    $('aiCards').replaceChildren(...(info?.offers || []).map(o => {
      const name = PLANS[o.id] || o.months + ' meses';
      const cta = 'Assinar ' + name.toLowerCase();
      let button = el('button', { type: 'button', disabled: true, textContent: cta });
      if (info.enabled && o.url?.startsWith('https://buy.stripe.com/')){
        // O servidor já põe no link o id de quem paga (api/_lib/checkout.js)
        button = el('a', { className: 'btn', href: o.url, target: '_blank', rel: 'noopener', textContent: cta });
      }
      return el('div', { className: 'plan' },
        el('span', { textContent: name }),
        el('b', {}, 'R$ ' + o.perMonth, el('small', { textContent: '/mês' })),
        el('span', { className: 'small muted', textContent: 'R$ ' + o.total + (o.months === 1 ? ' cobrados todo mês' : o.months === 12 ? ' por ano' : ' a cada ' + o.months + ' meses') }),
        el('span', { className: 'small save', textContent: o.savePct > 0 ? 'economize ' + o.savePct + '%' : '' }),
        button);
    }));
  }

  /* ---- Liberação: o botão só existe para quem o servidor libera ---- */
  async function check(){
    const owner = user;
    let r = null, answered = true;
    checking = true;
    try { r = await cloud.ai('GET', 'ai'); }
    catch (e) { answered = e.status === 404; if (owner === user && $('aiDlg').open) err(e.message); }
    checking = false;
    if (owner !== user){ if (user) check(); return; }
    checked = answered;
    if (r) info = r.allowed === true ? r : null;
    $('btnMechanic').hidden = !info;
    if (!info && $('aiDlg').open && answered) $('aiDlg').close();
    drawPlans(); render();
  }
  function onCloud(){
    const id = cloud.state().user?.id || null;
    if (id !== user){
      // Trocou de conta: nada da anterior fica na tela nem no aparelho
      user = id; info = null; checked = false; mode = 'sub';
      chats = { sub: fresh(), own: fresh() };
      const k = byok.get();
      if (k && id && k.owner !== id) byok.clear();
      $('btnMechanic').hidden = true;
      if ($('aiDlg').open) $('aiDlg').close();
      $('aiList').textContent = ''; $('aiKey').value = ''; $('aiQ').value = ''; err('');
      drawPlans(); drawLog(); render();
    }
    if (user && !checked && !checking) check();
  }

  /* ---- Histórico guardado (só assinatura) ---- */
  async function loadList(){
    const owner = user;
    let list;
    try { list = (await cloud.ai('GET', 'ai/conversations')).conversations; }
    catch (e) { if (owner === user && e.status !== 404) err(e.message); return; }
    if (owner !== user) return;
    $('aiList').replaceChildren(...list.map(c => {
      const date = new Date(c.updatedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      const open = el('button', { type: 'button', className: 'mini', textContent: 'Abrir', ariaLabel: 'Abrir conversa: ' + c.title });
      const del = el('button', { type: 'button', className: 'mini danger', textContent: 'Apagar', ariaLabel: 'Apagar conversa: ' + c.title });
      open.onclick = () => openChat(c.id);
      del.onclick = () => deleteChat(c);
      return el('div', { className: 'mitem' },
        el('div', { className: 'mhead' }, el('b', { textContent: c.title })),
        el('p', { className: 'small muted', textContent: date + ' · ' + c.questions + (c.questions === 1 ? ' pergunta' : ' perguntas') }),
        el('div', { className: 'row' }, open, del));
    }));
    render();
  }
  async function openChat(id){
    const owner = user;
    try {
      const { conversation: c } = await cloud.ai('GET', 'ai/conversations/' + encodeURIComponent(id));
      if (owner !== user) return;
      const log = c.messages.map(m => ({ role: m.role, text: m.text }));
      chats.sub = { ...fresh(), id: c.id, log, n: log.filter(m => m.role === 'user').length };
      err(''); drawLog(); render();
      $('aiLog').firstChild?.scrollIntoView({ block: 'nearest' });
    } catch (e) { err(e.message); }
  }
  async function deleteChat(c){
    if (!confirm('Apagar a conversa “' + c.title + '”? Isso não pode ser desfeito.')) return;
    try {
      await cloud.ai('DELETE', 'ai/conversations/' + encodeURIComponent(c.id));
      if (chats.sub.id === c.id){ chats.sub = fresh(); drawLog(); }
      await loadList();
    } catch (e) { err(e.message); }
  }
  $('aiWipe').onclick = async () => {
    if (!confirm('Apagar todas as conversas guardadas? Isso não pode ser desfeito.')) return;
    try {
      await cloud.ai('DELETE', 'ai/conversations', { confirm: 'APAGAR' });
      chats.sub = fresh(); drawLog(); await loadList();
    } catch (e) { err(e.message); }
  };

  /* ---- Perguntar ---- */
  async function askPlan(c, question){
    const body = c.id ? { question, conversationId: c.id } : { question, snapshot: takeSnapshot() };
    const r = await cloud.ai('POST', 'ai/ask', body);
    if (r.saved){ c.id = r.conversationId; c.n++; }
    if (info){ info.questionsLeft = r.questionsLeft; info.dayLeft = Math.max(0, info.dayLeft - 1); }
    return { answer: r.answer, cut: r.truncated, note: r.saved ? '' : 'Esta resposta não foi guardada no histórico.' };
  }
  async function askOwn(c, question){
    const k = savedKey();
    if (!k) throw new Error('Salve a sua chave antes de perguntar.');
    // "<" escapado: um nome de sensor não consegue fechar a marca <dados>. A conversa toda fala da mesma leitura
    c.data ??= '<dados>' + JSON.stringify(takeSnapshot()).replace(/</g, '\\u003c') + '</dados>\n\n';
    const turns = [...c.log.slice(-MAX_TURNS).map(m => ({ role: m.role, content: m.text })), { role: 'user', content: question }];
    turns[0] = { role: 'user', content: c.data + turns[0].content };
    const r = await byok.ask({ provider: k.provider, model: k.model, key: k.key, messages: turns, maxTokens: MAX_TOKENS });
    return { answer: cloud.aiScrub(r.text), cut: r.stop === 'max_tokens', note: '' };
  }
  async function ask(typed){
    if (asking || !typed || !canAsk()) return;
    const m = mode, c = chats[m], question = cloud.aiScrub(typed);
    const current = () => chats[m] === c;
    asking = true; c.pending = question; err('');
    add('eu', question); render();
    try {
      const r = await (m === 'own' ? askOwn : askPlan)(c, question);
      if (!current()) return;
      const text = r.answer + (r.cut ? '\n\n(resposta cortada)' : '');
      c.log.push({ role: 'user', text: question }, { role: 'assistant', text });
      c.pending = null;
      if (mode === m){ add('ia', text); $('aiQ').value = ''; err(r.note); }
      if (m === 'sub') loadList();
    } catch (e) {
      if (!current()) return;
      c.pending = null;
      if (e.code === 'ai_conversation_not_found'){ chats.sub = fresh(); loadList(); }
      if (e.code === 'ai_conversation_full') c.n = MAX_QUESTIONS;
      if (mode === m){ drawLog(); err(e.code === 'ai_conversation_not_found' ? 'Essa conversa não existe mais. Envie de novo para começar outra.' : e.message); }
      if (['ai_no_plan', 'ai_terms', 'ai_disabled'].includes(e.code)) check();
    } finally {
      c.pending = null; asking = false; render();
    }
  }

  /* ---- Chave própria ---- */
  function fillProvider(model){
    const list = byok.MODELS[$('aiProv').value], k = savedKey();
    $('aiModels').replaceChildren(...list.map(v => el('option', { value: v })));
    $('aiModel').value = model || list[0];
    $('aiKey').placeholder = k?.provider === $('aiProv').value ? 'Chave já salva' : 'Cole a chave aqui';
  }
  function fillKey(){
    const k = savedKey();
    if (k) $('aiProv').value = k.provider;
    fillProvider(k?.model);
    $('aiKey').value = ''; $('aiRemember').checked = !!k?.remember; $('aiKeyMsg').textContent = '';
    $('aiKeyBox').open = !k;
    $('aiKeyClear').hidden = !k;
  }
  $('aiProv').onchange = () => fillProvider(savedKey()?.provider === $('aiProv').value ? savedKey().model : '');
  $('aiKeyForm').onsubmit = e => {
    e.preventDefault();
    const provider = $('aiProv').value, k = savedKey();
    try {
      byok.set({ provider, model: $('aiModel').value.trim(), remember: $('aiRemember').checked, owner: user,
        key: $('aiKey').value.trim() || (k?.provider === provider ? k.key : '') });
      fillKey(); $('aiKeyMsg').textContent = 'Chave salva.'; $('aiKeyBox').open = true; err('');
    } catch (ex) { $('aiKeyMsg').textContent = ex.message; }
    render();
  };
  $('aiKeyClear').onclick = () => {
    byok.clear(); chats.own = fresh(); fillKey(); drawLog(); render();
    $('aiKeyMsg').textContent = 'Chave apagada deste aparelho.';
  };

  /* ---- Botões ---- */
  $('btnMechanic').onclick = () => {
    $('shareDlg').close();
    if (!info?.active && savedKey()) mode = 'own';
    err(''); $('aiExportOut').textContent = ''; $('aiCopyId').textContent = 'Copiar ID';
    fillKey(); drawPlans(); drawLog(); render();
    $('aiDlg').showModal();
    check(); loadList();
  };
  $('aiModes').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    mode = b.dataset.mode; err(''); drawLog(); render();
  };
  $('aiClose').onclick = () => $('aiDlg').close();
  $('aiAccept').onclick = async () => {
    try { await cloud.ai('PUT', 'ai/terms', { version: info.termsVersion }); await check(); }
    catch (e) { err(e.message); }
  };
  $('aiCopyId').onclick = async () => { $('aiCopyId').textContent = await copyText(info.userId) ? 'Copiado' : 'Selecione e copie'; };
  $('aiExport').onclick = () => exportAction('tudo', 'ai', $('aiExportOut'));
  $('aiForm').onsubmit = e => { e.preventDefault(); ask($('aiQ').value.trim()); };
  $('aiChips').onclick = e => { const b = e.target.closest('button'); if (b) ask(b.textContent); };
  $('aiNew').onclick = () => { chats[mode] = fresh(); err(''); drawLog(); render(); $('aiQ').focus(); };
  // Voltou da aba do pagamento: o plano pode ter mudado
  document.addEventListener('visibilitychange', () => { if (!document.hidden && $('aiDlg').open && !checking) check(); });
  addEventListener('cloud', onCloud);
  addEventListener('online', onCloud);
  onCloud();
})();

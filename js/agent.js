/* ============ Conectar agente (MCP), só leitura: subtela própria em Ajustes ============ */
// Tokens pessoais (docs/ao-vivo-mcp.md, seção 4.2). O token existe só nesta tela, uma vez: não vai para
// localStorage, endereço nem log(). A linha aparece antes do termo; o termo é pedido ao gerar o token.
(() => {
  let secret = '', tokens = null, loading = 0, lastUser = null;
  const x = s => esc(s).replace(/'/g, '&#39;');
  const date = t => new Date(t).toLocaleDateString('pt-BR');
  const command = token => 'claude mcp add --transport http elm327 ' + location.origin +
    '/api/mcp --header "Authorization: Bearer ' + token + '"';
  const errText = e => e.status === 404 ? 'Este servidor ainda não tem o acesso para agentes.'
    : e.status === 0 ? 'Sem conexão com o servidor. Tente de novo.' : e.message;
  const open = () => tabOpen('agente');

  function clear(){
    secret = ''; $('tkCmd').value = ''; $('tkTok').value = ''; $('tkCopied').textContent = '';
    $('tkDone').hidden = true;
  }
  function render(){
    const s = cloud.state();
    $('agLogin').hidden = !!s.user;
    // Conta fora da lista do ao vivo: o servidor recusa o token, então nem oferece
    const off = !!s.user && typeof live !== 'undefined' && live.refused();
    $('agOff').hidden = !off;
    $('tkForm').hidden = !s.user || !!secret || off;
    $('agIntro').hidden = !!secret;   // com o token na tela, só o que importa: copiar
    // A localização só pode ser oferecida a quem já aceitou mandar GPS no termo
    $('tkGpsRow').hidden = !s.consent?.gps || s.needsConsent;
    if (!s.user){ $('tkList').innerHTML = ''; return; }
    if (!tokens) return;
    const now = Date.now(), active = tokens.filter(t => !t.revokedAt && Date.parse(t.expiresAt) > now);
    $('tkList').innerHTML = active.length ? '<h3>Tokens ativos</h3>' + active.map(t =>
      '<div class="mitem"><div class="mhead"><b>' + x(t.name) + '</b><span class="lvl lvl-ok">Ativo</span></div>' +
      '<p class="small muted">Até ' + x(date(t.expiresAt)) + ' · ' + (t.includeGps ? 'vê a localização' : 'sem localização') +
      ' · ' + (t.lastUsedAt ? 'usado em ' + x(date(t.lastUsedAt)) : 'nunca usado') + '</p>' +
      '<div class="row"><button type="button" class="mini danger" data-revoke="' + x(t.id) + '" aria-label="Revogar ' + x(t.name) + '">Revogar</button></div></div>').join('')
      : '';
  }
  async function load(){
    const s = cloud.state();
    // Sem termo o servidor não lista: não há token para mostrar
    if (!s.user || s.needsConsent){ tokens = []; render(); return; }
    const mine = ++loading;
    try {
      const list = await cloud.tokens();
      if (mine !== loading) return;
      tokens = list; $('tkErr').textContent = ''; render();
    } catch (e) { if (mine === loading) $('tkErr').textContent = errText(e); }
  }

  $('agLoginBtn').onclick = () => loginThen('agente');
  $('tkForm').onsubmit = async e => {
    e.preventDefault();
    if ($('tkCreate').disabled) return;
    $('tkErr').textContent = '';
    // O termo é pedido aqui, na hora; aceito, o token sai em seguida
    if (cloud.state().needsConsent){
      if (!await askConsent()){ $('tkErr').textContent = 'Sem aceitar o termo, não dá para gerar o token.'; return; }
      render();
    }
    $('tkCreate').disabled = true;
    try {
      const r = await cloud.createToken({ name: $('tkName').value.trim() || 'Agente', days: +$('tkDays').value,
        includeGps: !$('tkGpsRow').hidden && $('tkGps').checked });
      secret = r.token; $('tkGps').checked = false;
      $('tkTok').value = secret;
      $('tkCmd').value = command(secret);
      $('tkDone').hidden = false; $('tkForm').hidden = true;
      $('tkCopyToken').focus();
      load();
    } catch (err) { $('tkErr').textContent = errText(err); }
    finally { $('tkCreate').disabled = false; }
  };
  const copy = async (text, ok, field) => {
    const done = await copyText(text);
    if (!done) field.select();
    $('tkCopied').textContent = done ? ok : 'Não consegui copiar. Selecione o texto e copie.';
  };
  $('tkCopyToken').onclick = () => copy(secret, 'Token copiado.', $('tkTok'));
  $('tkCopy').onclick = () => { $('tkCmd').closest('details').open = true; copy($('tkCmd').value, 'Comando copiado.', $('tkCmd')); };
  $('tkOk').onclick = () => { clear(); render(); $('tkName').focus(); };
  $('tkList').onclick = async e => {
    const b = e.target.closest('[data-revoke]'); if (!b || b.disabled) return;
    if (!confirm('Revogar este acesso? O agente para de ler em até 1 minuto.')) return;
    b.disabled = true;
    try { await cloud.revokeToken(b.dataset.revoke); clear(); await load(); render(); $('agente').focus(); }
    catch (err) { b.disabled = false; $('tkErr').textContent = errText(err); }
  };
  addEventListener('cloud', () => {
    const id = cloud.state().user?.id || null;
    if (id !== lastUser){ lastUser = id; tokens = null; loading++; clear(); $('tkList').innerHTML = ''; $('tkErr').textContent = ''; }
    if (open()){ render(); if (!tokens) load(); }
  });
  // Entrou na tela: carrega. Saiu: o token some
  addEventListener('tab', e => {
    if (e.detail === 'agente'){
      $('tkErr').textContent = ''; render(); load();
      if (typeof live !== 'undefined') Promise.resolve(live.probe()).then(render);
      // Sem a API (github.io) esta tela não existe
      cloud.ready.then(() => { if (!cloud.state().available && open()) go('ajustes'); });
    }
    else if (secret){ clear(); render(); }
  });
  // Aberta direto pelo endereço (#agente): a primeira troca de tela veio antes deste arquivo
  cloud.ready.then(() => { if (!open()) return; if (!cloud.state().available) go('ajustes'); else { render(); load(); } });
})();

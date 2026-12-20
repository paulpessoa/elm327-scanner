/* ============ Minha conta: conectar um agente (MCP), só leitura ============ */
// Tokens pessoais (docs/ao-vivo-mcp.md, seção 4.2). O token existe só nesta tela, uma vez: não vai para
// localStorage, endereço nem log().
(() => {
  let secret = '', tokens = null, loading = 0, lastUser = null;
  const x = s => esc(s).replace(/'/g, '&#39;');
  const date = t => new Date(t).toLocaleDateString('pt-BR');
  const command = token => 'claude mcp add --transport http elm327 ' + location.origin +
    '/api/mcp --header "Authorization: Bearer ' + token + '"';
  const errText = e => e.status === 404 ? 'Este servidor ainda não tem o acesso para agentes.'
    : e.status === 0 ? 'Sem conexão com o servidor. Tente de novo.' : e.message;

  function clear(){
    secret = ''; $('tkCmd').value = ''; $('tkCopied').textContent = '';
    $('tkDone').hidden = true;
  }
  function render(){
    const s = cloud.state();
    $('tkForm').hidden = s.needsConsent || !!secret;
    $('tkNeed').hidden = !s.needsConsent;
    $('tkGpsRow').hidden = !s.consent?.gps;
    if (!tokens) return;
    const now = Date.now(), active = tokens.filter(t => !t.revokedAt && Date.parse(t.expiresAt) > now);
    $('tkList').innerHTML = active.length ? active.map(t =>
      '<div class="mitem"><div class="mhead"><b>' + x(t.name) + '</b><span class="lvl lvl-ok">Ativo</span></div>' +
      '<p class="small muted">Vale até ' + x(date(t.expiresAt)) + ' · ' + (t.includeGps ? 'vê a localização' : 'sem localização') +
      ' · ' + (t.lastUsedAt ? 'usado em ' + x(date(t.lastUsedAt)) : 'ainda não usado') + '</p>' +
      '<div class="row"><button type="button" class="mini danger" data-revoke="' + x(t.id) + '" aria-label="Revogar ' + x(t.name) + '">Revogar</button></div></div>').join('')
      : '<p class="small muted">Nenhum agente conectado.</p>';
  }
  async function load(){
    const mine = ++loading;
    try {
      const list = await cloud.tokens();
      if (mine !== loading) return;
      tokens = list; $('tkErr').textContent = ''; render();
    } catch (e) { if (mine === loading) $('tkErr').textContent = errText(e); }
  }

  $('ctAgent').addEventListener('toggle', () => { if ($('ctAgent').open){ render(); load(); } else clear(); });
  $('tkForm').onsubmit = async e => {
    e.preventDefault();
    if ($('tkCreate').disabled) return;
    $('tkCreate').disabled = true; $('tkErr').textContent = '';
    try {
      const r = await cloud.createToken({ name: $('tkName').value.trim() || 'Agente', days: +$('tkDays').value,
        includeGps: !$('tkGpsRow').hidden && $('tkGps').checked });
      secret = r.token; $('tkGps').checked = false;
      $('tkCmd').value = command(secret);
      $('tkDone').hidden = false; $('tkForm').hidden = true;
      $('tkCmd').focus(); $('tkCmd').select();
      load();
    } catch (err) { $('tkErr').textContent = errText(err); }
    finally { $('tkCreate').disabled = false; }
  };
  const copy = async (text, ok) => {
    const done = await copyText(text);
    if (!done) $('tkCmd').select();
    $('tkCopied').textContent = done ? ok : 'Não consegui copiar. Selecione o texto e copie.';
  };
  $('tkCopy').onclick = () => copy($('tkCmd').value, 'Comando copiado.');
  $('tkCopyToken').onclick = () => copy(secret, 'Token copiado.');
  $('tkOk').onclick = () => { clear(); render(); $('tkName').focus(); };
  $('tkList').onclick = async e => {
    const b = e.target.closest('[data-revoke]'); if (!b || b.disabled) return;
    if (!confirm('Revogar este acesso? O agente para de ler em até 1 minuto.')) return;
    b.disabled = true;
    try { await cloud.revokeToken(b.dataset.revoke); clear(); await load(); render(); $('ctAgentSum').focus(); }
    catch (err) { b.disabled = false; $('tkErr').textContent = errText(err); }
  };
  addEventListener('cloud', () => {
    const id = cloud.state().user?.id || null;
    if (id !== lastUser){ lastUser = id; tokens = null; loading++; clear(); $('tkList').innerHTML = ''; $('tkErr').textContent = ''; $('ctAgent').open = false; }
    else if ($('ctAgent').open) render();
  });
  // Saiu da tela: o token some
  addEventListener('tab', e => { if (e.detail !== 'conta' && secret){ clear(); render(); } });
})();

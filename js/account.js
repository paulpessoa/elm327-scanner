/* ============ Telas da nuvem: Minha conta, envio e links (textos em docs/textos-nuvem.md) ============ */
// Só interface: tudo que fala com o servidor está em cloud.js. Sem a API, a classe "cloud" nunca entra no
// <body> e o app fica como sempre. Nada daqui vai para o log(): o log é o que o usuário envia.
(() => {
  const KINDS = { log: 'Log de comunicação', trip: 'Viagem gravada', report: 'Relatório' };
  let remote = null, remoteErr = '', queue = [], lastUser = null, leaving = false, wasSending = false;
  let codeEmail = '', resendAt = 0, resendTimer = null, loading = 0, settled = false;
  let consentWait = null;   // askConsent() em andamento: resolve quando o diálogo do termo fecha
  let returnTab = null;     // tela que pediu o login (ex.: Conectar agente): volta para ela ao entrar

  const x = s => esc(s).replace(/'/g, '&#39;');
  const date = t => new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const size = b => b < 1e6 ? Math.max(1, Math.round(b / 1000)) + ' KB' : (b / 1048576).toFixed(1).replace('.', ',') + ' MB';
  const open = () => tabOpen('conta');
  const MSG = {
    network: 'Não conseguimos falar com o servidor. Verifique a conexão e tente de novo.',
    unauthorized: 'Sua sessão venceu. Entre de novo para continuar enviando.',
    invalid_otp: 'Código incorreto. Confira os números e tente de novo.',
    rate_limited: 'Muitas ações seguidas. Espere um minuto.',
    item_quota: 'Você chegou ao limite da conta (200 envios ou 100 MB). Apague um envio antes de enviar outro.',
    account_quota: 'Você chegou ao limite da conta (200 envios ou 100 MB). Apague um envio antes de enviar outro.',
    item_too_large: 'Este envio passa de 20 MB, o limite por item. Ele não pode ser enviado.',
    internal_error: 'Algo deu errado do nosso lado. Tente de novo daqui a pouco.'
  };
  // Só o erro definitivo fica guardado na fila (cloud.js): o servidor recusou
  const refused = msg => 'O servidor recusou este item: ' + x(msg) + ' Não vamos tentar de novo sozinhos.';
  const errText = e => MSG[e.code] || (e.status >= 500 && e.code !== 'auth_unavailable' ? MSG.internal_error : e.message);
  // Trocar o conteúdo sem mudança faria o leitor de tela repetir e o foco sumir
  function setHtml(el, html){
    if (el._html === html) return;
    const key = el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    el._html = html; el.innerHTML = html;
    if (key) (el.querySelector('[data-k="' + CSS.escape(key) + '"]') || el.closest('section')).focus({ preventScroll: true });
  }
  const say = (text, bad) => { const el = $('ctMsg'); el.textContent = text; el.classList.toggle('c-bad', !!bad); if (text && open()) el.scrollIntoView({ block: 'nearest' }); };
  // Botão ocupado: não deixa mandar duas vezes e mostra o erro sem perder o que foi digitado
  async function busy(btn, fn, onError = e => say(errText(e), true)){
    // aria-disabled e não disabled: desabilitar de verdade tira o foco de quem usa teclado
    if (btn.getAttribute('aria-disabled') === 'true') return;
    btn.setAttribute('aria-disabled', 'true');
    try { await fn(); } catch (e) { onError(e); }
    finally { btn.removeAttribute('aria-disabled'); }
  }

  /* ---- Estado ---- */
  function apply(){
    const s = cloud.state();
    document.body.classList.toggle('cloud', s.available);
    $('contaResumo').textContent = s.user ? s.user.email : 'Entrar';
    const id = s.user?.id || null;
    if (id !== lastUser){
      if (lastUser){
        remote = null; queue = []; remoteErr = '';
        for (const el of [$('ctQueue'), $('ctItems')]) setHtml(el, '');
        $('lkDlg').close();
        $('ctData').open = false; $('ctQueueBox').hidden = true;
        say(leaving || id ? '' : MSG.unauthorized, true);
      }
      if ($('termDlg').open) $('termDlg').close();
      lastUser = id; leaving = false; codeStep(false);
    }
    const sent = wasSending && !s.sending;
    wasSending = s.sending;
    if (!open()) return;
    if (!s.available){ if (settled) go('ajustes'); return; }
    $('ctLogin').hidden = !!s.user;
    // O termo é pedido na hora de enviar (askConsent). Ver, baixar e apagar não dependem dele (LGPD)
    $('ctMain').hidden = !s.user;
    $('ctPending').hidden = !s.needsConsent;
    $('ctOptsBox').hidden = s.needsConsent;
    $('ctOffline').hidden = navigator.onLine;
    if (!s.user) return;
    $('ctWho').textContent = s.user.email;
    if (!s.needsConsent && document.activeElement?.closest('#ctOpts') == null){ $('ctVin').checked = s.consent.vin; $('ctGps').checked = s.consent.gps; }
    if (sent || !remote) refresh(); else renderLists();
  }
  async function refresh(){
    const s = cloud.state();
    if (!open() || !s.user) return;
    const mine = ++loading;
    queue = await cloud.queue().catch(() => []);
    if (!remote) renderLists();
    try {
      const [list, shares] = await Promise.all([cloud.items(), cloud.shares()]);
      if (mine !== loading || cloud.state().user?.id !== s.user.id) return;
      remote = { ...list, shares }; remoteErr = '';
    } catch (e) { if (mine !== loading) return; remoteErr = errText(e); }
    renderLists();
  }

  /* ---- Fila e Meus envios ---- */
  function queueStatus(q){
    if (q.error) return refused(q.error);
    if (!navigator.onLine) return 'Sem conexão. Sai quando voltar.';
    const wait = Math.ceil((q.nextAt - Date.now()) / 1000);
    if (wait > 0) return 'Nova tentativa em ' + (wait > 90 ? Math.ceil(wait / 60) + ' min' : wait + ' s') + '.';
    return cloud.state().sending ? 'Enviando' : 'Aguardando envio';
  }
  const pill = q => q ? q.error ? '<span class="lvl lvl-bad">Não enviado</span>' : '<span class="lvl lvl-warn">Aguardando envio</span>' : '<span class="lvl lvl-ok">Na nuvem</span>';
  async function renderLists(){
    const before = queue.length;
    queue = await cloud.queue().catch(() => []);
    if (!open()) return;
    setHtml($('ctQueue'), queue.length ? queue.map(q =>
      '<div class="mitem"><div class="mhead"><b>' + x(q.title) + '</b>' + pill(q) + '</div><p class="small muted">' + queueStatus(q) + '</p><div class="row">' +
      (q.error ? '<button class="mini" data-act="retry" data-id="' + x(q.clientId) + '" data-k="r' + x(q.clientId) + '" aria-label="Tentar de novo: ' + x(q.title) + '">Tentar de novo</button>' : '') +
      '<button class="mini danger" data-act="discard" data-id="' + x(q.clientId) + '" data-k="d' + x(q.clientId) + '" aria-label="Tirar da fila: ' + x(q.title) + '">Tirar da fila</button></div></div>').join('')
      : '');
    $('ctQueueBox').hidden = !queue.length;
    // Algo saiu da fila sem passar por "sending" (ex.: envio muito rápido): a lista do servidor mudou
    if (before > queue.length && remote) { refresh(); return; }
    renderItems();
  }
  function renderItems(){
    const retry = remoteErr ? '<p class="small c-bad">' + x(remoteErr) + '</p><div class="row"><button class="mini" data-act="reload" data-k="reload">Tentar de novo</button></div>' : '';
    if (!remote){ $('ctUsage').textContent = ''; setHtml($('ctItems'), retry || '<p class="small muted">Carregando…</p>'); return; }
    const { items, usage, limits, shares } = remote, pending = new Map(queue.map(q => [q.clientId, q]));
    $('ctUsage').textContent = items.length ? usage.items + ' de ' + limits.items + ' envios · ' + size(usage.bytes) + ' de ' + size(limits.bytes) : '';
    setHtml($('ctItems'), retry + (items.length ? items.map(it => {
      const q = pending.get(it.clientId);
      const links = shares.filter(h => h.itemId === it.id && !h.revokedAt && Date.parse(h.expiresAt) > Date.now());
      return '<div class="mitem"><div class="mhead"><b>' + x(it.title) + '</b>' + pill(q) + '</div>' +
        '<p class="small muted">' + [KINDS[it.kind] || it.kind, it.carLabel, size(it.bytes)].filter(Boolean).map(x).join(' · ') + '</p>' +
        links.map(h => '<div class="lkrow"><p class="small">Link válido até ' + x(date(h.expiresAt)) + ' · ' +
          (h.hideVin && h.hideGps ? 'VIN e localização escondidos' : !h.hideVin && !h.hideGps ? 'mostra VIN e localização' : h.hideVin ? 'mostra a localização' : 'mostra o VIN') +
          (h.views ? ' · aberto ' + h.views + (h.views === 1 ? ' vez' : ' vezes') : ' · ainda não foi aberto') + '</p><button class="mini danger" data-act="revoke" data-id="' + x(h.id) + '" data-k="v' + x(h.id) +
          '" aria-label="Revogar link de ' + x(it.title) + ', válido até ' + x(date(h.expiresAt)) + '">Revogar link</button></div>').join('') +
        '<div class="row">' + (q ? '' : '<button class="mini" data-act="share" data-id="' + x(it.id) + '" data-k="s' + x(it.id) + '" aria-label="Compartilhar ' + x(it.title) + '">Compartilhar</button>') +
        '<button class="mini danger" data-act="del" data-id="' + x(it.id) + '" data-k="x' + x(it.id) + '" aria-label="Apagar envio ' + x(it.title) + '">Apagar envio</button></div></div>';
    }).join('') : retry ? '' : '<div class="empty"><p>Nenhum envio ainda.</p>' +
      '<button class="primary" data-go="viagens" data-k="go">Ir para Viagens</button></div>'));
  }
  const onAct = e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const { act, id } = b.dataset;
    if (act === 'reload') return busy(b, refresh);
    if (act === 'retry') return busy(b, () => cloud.retry(id));
    if (act === 'discard'){
      const q = queue.find(i => i.clientId === id);
      if (!confirm('Tirar “' + q?.title + '” da fila? Ele não vai ser enviado. A cópia neste aparelho continua aqui.')) return;
      return busy(b, async () => {
        // O que já subiu pela metade sai junto, senão fica um envio incompleto na nuvem
        const half = remote?.items.find(i => i.clientId === id);
        if (half) await cloud.deleteItem(half.id); else await cloud.discard(id);
        await refresh();
      });
    }
    const it = remote?.items.find(i => i.id === id);
    if (act === 'share' && it) return shareDialog(it);
    if (act === 'del' && it){
      if (!confirm('Apagar “' + it.title + '” da nuvem? Os links dele param de funcionar. Isso não pode ser desfeito. A cópia neste aparelho continua aqui.')) return;
      busy(b, async () => { await cloud.deleteItem(id); await refresh(); say('Envio apagado da nuvem.'); $('ctItemsHead').focus(); });
    }
    if (act === 'revoke'){
      if (!confirm('Revogar este link? Quem tiver o endereço não consegue mais abrir o envio.')) return;
      busy(b, async () => { await cloud.revoke(id); await refresh(); say('Link revogado. Ele não abre mais.'); $('ctItemsHead').focus(); });
    }
  };
  $('ctQueue').onclick = onAct;
  $('ctItems').onclick = onAct;

  /* ---- Folha do link: o endereço só existe aqui, fora do que é redesenhado ---- */
  let shareId = null;
  function shareDialog(it){
    shareId = it.id;
    $('lkTitle').textContent = 'Compartilhar ' + it.title;
    $('lkForm').reset(); $('lkForm').hidden = false; $('lkDone').hidden = true;
    $('lkErr').textContent = ''; $('lkCopied').textContent = ''; $('lkUrl').value = '';
    $('lkDlg').showModal();
  }
  $('lkForm').onsubmit = e => {
    e.preventDefault();
    $('lkErr').textContent = '';
    busy($('lkCreate'), async () => {
      const r = await cloud.share(shareId, { days: +$('lkDays').value, hideVin: !$('lkVin').checked, hideGps: !$('lkGps').checked });
      $('lkForm').hidden = true; $('lkDone').hidden = false;
      $('lkUrl').value = r.url; $('lkUrl').focus(); $('lkUrl').select();
      refresh();
    }, err => { $('lkErr').textContent = errText(err); });
  };
  $('lkCopy').onclick = async () => {
    const ok = await copyText($('lkUrl').value);
    if (!ok) $('lkUrl').select();
    $('lkCopied').textContent = ok ? 'Link copiado.' : 'Não consegui copiar. Selecione o endereço e copie.';
  };
  $('lkClose').onclick = () => $('lkDlg').close();
  $('lkDlg').addEventListener('close', () => {
    $('lkUrl').value = '';
    // A lista foi redesenhada com o link novo: o foco volta para o botão do mesmo envio
    $('ctItems').querySelector('[data-k="' + CSS.escape('s' + shareId) + '"]')?.focus();
  });

  /* ---- Entrar ---- */
  function codeStep(on){
    $('ctEmailForm').hidden = on; $('ctCodeForm').hidden = !on;
    $('ctCode').value = ''; $('ctErr').textContent = ''; $('ctResent').textContent = '';
    $('ctCode').removeAttribute('aria-invalid'); $('ctEmail').removeAttribute('aria-invalid');
  }
  function cooldown(){
    resendAt = Date.now() + 30000;
    clearInterval(resendTimer);
    const tick = () => {
      const left = Math.ceil((resendAt - Date.now()) / 1000);
      $('ctResend').disabled = left > 0;
      $('ctResend').textContent = left > 0 ? 'Reenviar código (' + left + ' s)' : 'Reenviar código';
      if (left <= 0) clearInterval(resendTimer);
    };
    resendTimer = setInterval(tick, 1000); tick();
  }
  const loginError = field => e => { $('ctErr').textContent = errText(e); field.setAttribute('aria-invalid', 'true'); field.focus(); };
  $('ctEmailForm').onsubmit = e => {
    e.preventDefault();
    const email = $('ctEmail').value.trim();
    $('ctErr').textContent = ''; $('ctEmail').removeAttribute('aria-invalid'); say('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return loginError($('ctEmail'))(new Error('Digite um e-mail completo, como nome@exemplo.com.'));
    busy($('ctSend'), async () => {
      await cloud.sendCode(email);
      codeEmail = email;
      codeStep(true); cooldown();
      $('ctCodeInfo').textContent = 'Código enviado para ' + email + '. Veja também o spam.';
      $('ctCode').focus();
    }, loginError($('ctEmail')));
  };
  $('ctCodeForm').onsubmit = e => {
    e.preventDefault();
    $('ctErr').textContent = ''; $('ctCode').removeAttribute('aria-invalid');
    busy($('ctEnter'), async () => {
      await cloud.signIn(codeEmail, $('ctCode').value);
      const back = returnTab; returnTab = null;
      if (back) return go(back);
      $('ctItemsHead').focus();   // "Entrou como" já diz quem entrou
    }, loginError($('ctCode')));
  };
  $('ctResend').onclick = async () => {
    $('ctErr').textContent = ''; $('ctResent').textContent = '';
    try { await cloud.sendCode(codeEmail); $('ctResent').textContent = 'Código enviado de novo. Use sempre o último que chegou.'; cooldown(); }
    catch (e) { loginError($('ctCode'))(e); }
  };
  $('ctOther').onclick = () => { codeStep(false); $('ctEmail').focus(); };

  /* ---- Termo, opções, dados e saída ---- */
  // O termo é pedido na hora da ação que precisa dele (enviar, ao vivo, token) e devolve para ela.
  // VIN e GPS sempre começam desmarcados. Resolve true só depois de o servidor guardar o aceite.
  function askConsent(){
    const s = cloud.state();
    if (!s.user) return Promise.resolve(false);
    if (!s.needsConsent) return Promise.resolve(true);
    if (consentWait) return consentWait.promise;
    $('ctTermVin').checked = false; $('ctTermGps').checked = false; $('ctTermErr').textContent = '';
    $('ctTermNew').hidden = !s.consent?.version;   // já tinha aceitado uma versão antiga
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    consentWait = { promise, resolve };
    $('termDlg').showModal();
    return promise;
  }
  const consentDone = ok => { const w = consentWait; consentWait = null; w?.resolve(ok); };
  window.askConsent = askConsent;
  $('ctTermsForm').onsubmit = e => {
    e.preventDefault();
    busy($('ctAccept'), async () => {
      await cloud.setConsent({ vin: $('ctTermVin').checked, gps: $('ctTermGps').checked });
      $('termDlg').close();
    }, err => { $('ctTermErr').textContent = errText(err); });
  };
  $('ctLater').onclick = () => $('termDlg').close();
  $('termDlg').addEventListener('close', () => consentDone(!cloud.state().needsConsent && !!cloud.state().user));
  $('ctReview').onclick = async () => { if (await askConsent()) say('Termo aceito. Já dá para enviar.'); };
  // Telas que precisam da conta mandam para o login e voltam depois
  window.loginThen = tab => { returnTab = tab; go('conta'); };
  $('ctOpts').onchange = async () => {
    try { await cloud.setConsent({ vin: $('ctVin').checked, gps: $('ctGps').checked }); $('ctOptsMsg').textContent = 'Opções salvas. Valem para os próximos envios.'; }
    catch (e) {
      const c = cloud.state().consent;
      if (c){ $('ctVin').checked = c.vin; $('ctGps').checked = c.gps; }
      $('ctOptsMsg').textContent = errText(e);
    }
  };
  $('ctDownload').onclick = () => busy($('ctDownload'), async () => {
    say('Preparando o arquivo…');
    await cloud.downloadData();
    say('Arquivo baixado.');
  });
  async function signOut(){
    const n = (await cloud.queue().catch(() => [])).length;
    if (n && !confirm((n === 1 ? 'Há 1 envio na fila que ainda não subiu.' : 'Há ' + n + ' envios na fila que ainda não subiram.') +
      ' Sair apaga essa fila. As gravações deste aparelho continuam aqui. Sair da conta?')) return;
    leaving = true;
    if (typeof live !== 'undefined') await live.stop('user');
    await cloud.signOut();
    say('Você saiu da conta.');
    $('ctEmail').focus();
  }
  $('ctOut').onclick = () => busy($('ctOut'), signOut);
  $('ctDelWord').oninput = e => { $('ctDel').disabled = e.target.value.trim() !== 'APAGAR'; };
  $('ctKeep').onclick = () => { $('ctDanger').open = false; $('ctDelWord').value = ''; $('ctDel').disabled = true; $('ctDanger').querySelector('summary').focus(); };
  $('ctDelForm').onsubmit = async e => {
    e.preventDefault();
    if ($('ctDelWord').value.trim() !== 'APAGAR') return;
    $('ctDel').disabled = true;
    leaving = true;
    try {
      await cloud.deleteAccount('APAGAR');
      $('ctKeep').click();
      say('Seus dados foram apagados da nuvem e você saiu da conta. Os arquivos deste aparelho continuam aqui.');
      $('ctEmail').focus();
    } catch (err) { leaving = false; $('ctDel').disabled = false; say(errText(err), true); }
  };

  /* ---- Botões "Enviar para a nuvem" ---- */
  // O recado fica logo abaixo dos botões de onde a pessoa tocou
  function note(btn){
    const row = btn.closest('.row');
    let el = row.nextElementSibling;
    if (!el?.classList.contains('clnote')){
      row.insertAdjacentHTML('afterend', '<p class="small clnote" role="status"></p>');
      el = row.nextElementSibling;
    }
    el.textContent = '';
    return el;
  }
  function send(btn, fn, retried = false){
    const out = note(btn);
    busy(btn, async () => {
      const { clientId } = await fn();
      if (navigator.onLine) await cloud.flush();
      const q = (await cloud.queue()).find(i => i.clientId === clientId);
      out.innerHTML = (!q ? 'Enviado. Você encontra em Meus envios.' : q.error ? refused(q.error)
        : 'Na fila: sai quando a conexão permitir.') + ' <button type="button" class="link" data-clopen>Abrir Minha conta</button>';
    }, e => {
      // Falta o termo: pede ali mesmo e, aceito, envia. Falta entrar: a conta resolve
      // Só uma nova tentativa, e só se o termo foi de fato pedido agora: se cliente e servidor discordam
      // sobre o termo, o erro aparece em vez de reenviar sem parar
      if (e.code === 'consent_required' && cloud.state().user && !retried && cloud.state().needsConsent){
        askConsent().then(ok => { if (ok) send(btn, fn, true); else out.textContent = 'Sem aceitar o termo, nada é enviado.'; });
        return;
      }
      if (e.code === 'unauthorized' || e.code === 'consent_required'){
        toAccount();
        say('Entre para enviar. Depois toque em “Enviar para a nuvem” de novo.');
        return;
      }
      out.textContent = errText(e);
    });
  }
  function toAccount(){ if ($('shareDlg').open) $('shareDlg').close(); go('conta'); }
  document.addEventListener('click', e => {
    if (e.target.closest('[data-clopen]')) return toAccount();
    const trip = e.target.closest('[data-send]');
    if (trip) send(trip, () => cloud.sendTrip(+trip.dataset.send));
  });
  $('btnLogSend').onclick = () => send($('btnLogSend'), () => cloud.sendLog());
  $('rpSend').onclick = () => rp.id && send($('rpSend'), () => cloud.sendTrip(rp.id));
  $('shareSend').onclick = () => send($('shareSend'), () => cloud.sendReport(shareKey));
  // O recado de um envio anterior não vale para o próximo
  const clearNotes = () => document.querySelectorAll('.clnote').forEach(n => n.textContent = '');
  $('btnShare').addEventListener('click', clearNotes);
  $('shareScope').addEventListener('click', clearNotes);

  /* ---- Início ---- */
  // "Apagar dados deste aparelho" (settings.js) sai da conta de propósito: não é sessão vencida
  addEventListener('cloudleave', () => { leaving = true; say(''); });
  addEventListener('cloud', apply);
  addEventListener('online', apply);
  addEventListener('offline', apply);
  addEventListener('tab', e => {
    clearNotes();
    if (e.detail !== 'conta'){ if (e.detail !== 'agente') returnTab = null; say(''); return; }
    // Vindo de um envio, o recado é escrito depois desta troca de tela
    remote = null; apply();
  });
  setInterval(() => open() && queue.length && renderLists(), 5000);
  cloud.ready.then(() => { settled = true; apply(); });
  apply();
})();

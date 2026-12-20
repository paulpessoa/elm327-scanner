/* ============ Ao vivo: o que o app lê sobe para a conta enquanto você dirige (opcional) ============ */
// Desenho e contrato em docs/ao-vivo-mcp.md (seções 3.2 e 4.1). Só liga pelo botão, com login e termo
// aceito. A cada 2 s sobe o último valor do que mudou; eventos urgentes vão em 300 ms. Sem rede não
// acumula fila: guarda o quadro que falhou (reenviado igual, o servidor ignora seq repetido), o estado
// atual e os eventos. Nada daqui vai para o log() e o VIN nunca sai.
const live = (() => {
  const KEEP = 'elm327.live';                     // eventos que não subiram (até 1 h), sem GPS nem VIN
  const EXTRA = ['p0D', 'p0C', 'p05', 'p04', 'p11', 'atrv'];   // lidos mesmo com o painel fechado
  const HOUR = 3600000, URGENT = 300, LOST = 120000, PER_MIN = 38;   // o servidor aceita 40 lotes/min
  const WHY = { user: 'Você parou a transmissão.', trip_end: 'Parou: a viagem terminou.',
    disconnected: 'Parou: o adaptador ficou desconectado.', max: 'Parou: chegou ao limite de 4 horas.',
    idle: 'Parou: sem conexão com o servidor. A gravação continua neste aparelho.' };
  let s = null;            // transmissão em andamento
  let starting = false, linked = false, note = '', noteTimer = null;
  const used = new Set();  // viagens já transmitidas: religar na mesma abre outra sessão
  const allowed = new Map();   // id da conta → true (liberada) ou a hora da última recusa
  const REPROBE = 60000;       // recusado: pergunta de novo, no máximo uma vez por minuto
  let probing = null;

  const consent = () => cloud.state().consent;
  const value = v => typeof v === 'number' ? (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null)
    : typeof v === 'string' ? cloud.redact(v).slice(0, 60) : null;

  /* ---- Coleta: só guarda o que mudou ---- */
  function collect(k, v){
    if (v == null || !sensorDef(k)) return;
    const x = value(v);
    if (x === null) return;
    if (s.sent.get(k) === x) s.changed.delete(k); else s.changed.set(k, x);
  }
  function event(kind, v, t = Date.now()){
    if (!s) return;
    s.events.push([Math.round(t), kind, v]);
    if (s.events.length > 200) s.events.shift();
    if (!s.urgentAt){ s.urgentAt = Date.now(); setTimeout(tick, URGENT); }
  }
  function build(me){
    const now = Date.now(), f = { seq: me.seq++, t: now, v: Object.fromEntries(me.changed) };
    for (const [k, x] of me.changed) me.sent.set(k, x);
    me.changed.clear();
    if (me.gps && me.includeGps && consent()?.gps) f.g = me.gps;
    me.gps = null;
    me.events = me.events.filter(e => now - e[0] < HOUR);
    if (me.events.length) f.e = me.events.splice(0, 20);
    me.urgentAt = me.events.length ? now : 0;
    return f;
  }
  // O termo pode ter mudado depois de o quadro ser montado
  const strip = f => { if (f.g && !consent()?.gps) delete f.g; return f; };
  const path = (me, tail) => 'live/sessions/' + encodeURIComponent(me.id) + '/' + tail;

  /* ---- Envio ---- */
  function tick(){
    const me = s;
    if (!me || me.closing) return;
    const now = Date.now();
    if (now >= me.endsAt) return void stop('max');
    if (me.lostAt && now - me.lostAt >= LOST) return void stop('disconnected');
    // Código de falha novo (health.js guarda em health.fresh)
    const codes = typeof health !== 'undefined' ? health.fresh.join() : '';
    if (codes !== me.dtc){ me.dtc = codes; if (codes) event('dtc', { codes: codes.split(',') }); }
    if (me.flight || now < me.waitUntil || navigator.onLine === false) return;
    const age = now - me.lastAt;
    const due = me.retry || (me.urgentAt && now - me.urgentAt >= URGENT) ||
      (age >= me.gap && (me.changed.size || me.events.length || me.gps)) || age >= me.pulse;
    if (!due) return;
    me.times = me.times.filter(t => now - t < 60000);
    if (me.times.length >= PER_MIN) return;
    me.times.push(now);
    me.flight = send(me).finally(() => { me.flight = null; });
  }
  async function send(me){
    const frame = strip(me.retry || build(me));
    me.lastAt = Date.now();
    try {
      const r = await cloud.live('POST', path(me, 'frames'), { frames: [frame] });
      const recovered = me.fails > 0;
      me.retry = null; me.fails = 0; me.waitUntil = 0;
      me.gap = Math.max(me.batch, +r?.nextInMs || 0);
      if (r?.ack >= me.seq) me.seq = r.ack + 1;   // sessão reaproveitada pelo servidor
      if (recovered){ me.lastAt = 0; forget(); paint(); }   // o estado atual vai em seguida
    } catch (e) { failed(me, frame, e); }
  }
  function failed(me, frame, e){
    const st = e.status;
    if (me.closing){ me.retry = frame; return; }
    if (e.code === 'gps_not_allowed'){ me.includeGps = false; delete frame.g; me.retry = frame; return; }
    if (e.code === 'live_quota') return void stop(null, 'Parou: acabaram os minutos de ao vivo de hoje.');
    if (st === 429){ me.retry = frame; me.waitUntil = Date.now() + (e.retry || 10) * 1000; return; }
    if (st === 401 || st === 403 || st === 404 || st === 409 || st === 503) return void stop(null, refusal(e));
    me.fails++;
    // 4xx: o servidor não vai aceitar este quadro nunca; rede e 5xx: repete o mesmo seq
    me.retry = st >= 400 && st < 500 ? null : frame;
    me.waitUntil = Date.now() + Math.min(30000, me.batch * 2 ** (me.fails - 1));
    keep(me);
    if (me.fails >= 10) return void stop('idle');
    paint();
  }
  function refusal(e){
    if (e.code === 'live_disabled') return 'O ao vivo não está liberado para esta conta.';
    if (e.code === 'live_ended') return 'Parou: o servidor encerrou a transmissão.';
    if (e.code === 'consent_required') return 'Parou: aceite o termo em Minha conta.';
    if (e.code === 'live_quota') return 'Acabaram os minutos de ao vivo de hoje.';
    if (e.status === 401) return 'Parou: entre de novo em Minha conta.';
    if (e.status === 404) return 'Este servidor ainda não tem o ao vivo.';
    return e.message;
  }

  /* ---- Eventos que não subiram: sobrevivem a fechar o app (até 1 h) ---- */
  function keep(me){
    const events = [...(me.retry?.e || []), ...me.events];
    if (!events.length) return;
    try { localStorage.setItem(KEEP, JSON.stringify({ owner: me.owner, id: me.id, seq: me.seq, at: Date.now(), events: events.slice(-30) })); } catch {}
  }
  function forget(){ try { localStorage.removeItem(KEEP); } catch {} }
  async function recover(){
    let o = null;
    try { o = JSON.parse(localStorage.getItem(KEEP) || 'null'); } catch {}
    const user = cloud.state().user;
    if (!o || s || !user) return;
    forget();
    if (o.owner !== user.id || !(Date.now() - o.at < HOUR)) return;
    try {
      await cloud.live('POST', path(o, 'frames'), { frames: [{ seq: o.seq, t: Date.now(), v: {}, e: o.events }] });
      await cloud.live('POST', path(o, 'end'), { reason: 'user' });
    } catch {}   // sessão já encerrada: não há o que fazer
  }

  /* ---- Quem não pode transmitir não vê o botão ---- */
  // Uma conta liberada depois de a página abrir passa a ver o botão sem recarregar: a recusa vale só
  // REPROBE ms, e voltar para a aba, conectar o adaptador ou abrir a conta pergunta de novo.
  const available = () => allowed.get(cloud.state().user?.id) === true;
  function probe(){
    const id = cloud.state().user?.id, was = allowed.get(id);
    if (!id || probing || was === true || (typeof was === 'number' && Date.now() - was < REPROBE)) return probing;
    probing = cloud.live('GET', 'live').then(() => allowed.set(id, true), e => {
      // 403 live_disabled, 404 (servidor sem a rota): fica escondido. Sem rede: pergunta de novo depois
      if (e.code === 'consent_required') allowed.set(id, true);
      else if (e.status === 403 || e.status === 404) allowed.set(id, Date.now());
    }).finally(() => { probing = null; paint(); });
    return probing;
  }

  /* ---- Ligar e desligar ---- */
  function say(text){
    note = text; clearTimeout(noteTimer);
    if (text) noteTimer = setTimeout(() => { note = ''; paint(); }, 30000);
    paint();
  }
  async function start(){
    if (s || starting) return;
    const st = cloud.state();
    if (!st.available || !st.user || !available()) return;
    if (!linked) return say('Conecte o adaptador primeiro.');
    // Falta o termo: pede aqui mesmo e, aceito, liga
    if (st.needsConsent && !await askConsent()) return say('Sem aceitar o termo, o ao vivo não liga.');
    starting = true; say('');
    try {
      if (!run) runStart(true);   // o mesmo que “Começar viagem”
      let t0 = run?.t0 || Date.now();
      if (used.has(t0)) t0 = Date.now();
      need('aovivo', EXTRA);
      const names = new Set([...EXTRA, ...store.m.keys(), ...[...engine.consumers.values()].flatMap(c => [...c.keys, ...c.fast])]);
      const keys = {};
      for (const k of names){ const d = sensorDef(k); if (d && supported(k)) keys[k] = { name: d.name, unit: d.unit }; }
      const r = await cloud.live('POST', 'live/sessions', { clientId: 'trip:' + t0, carLabel: cloud.carName(), startedAt: new Date(t0).toISOString(), keys });
      used.add(t0);
      if (cloud.state().user?.id !== st.user.id) return release('aovivo');   // saiu da conta enquanto ligava
      const batch = r.policy?.batchMs || 2000;
      s = { owner: st.user.id, id: r.session.id, seq: Number.isInteger(r.session.lastSeq) ? Math.max(0, r.session.lastSeq + 1) : 0,
        includeGps: r.session.includeGps === true, batch, gap: batch, pulse: (r.policy?.pulseS || 15) * 1000,
        endsAt: Date.now() + (r.policy?.maxS || 14400) * 1000, changed: new Map(), sent: new Map(), events: [], gps: null,
        retry: null, flight: null, closing: false, lastAt: 0, waitUntil: 0, urgentAt: 0, fails: 0, lostAt: 0, dtc: '', times: [] };
      s.ticker = setInterval(tick, 500);
      for (const k of store.m.keys()){ const v = fresh(k, 15000); if (v != null) collect(k, v); }
      event('trip', 'start'); event('link', 'up');
      if (!linked) stop('disconnected'); else tick();
    } catch (e) { release('aovivo'); say(e.status === 0 ? 'Sem conexão: não deu para ligar o ao vivo.' : refusal(e)); }
    finally { starting = false; paint(); }
  }
  // reason: o que vai no /end; null = o servidor já recusou, não há o que encerrar
  async function stop(reason, message){
    const me = s;
    if (!me || me.closing) return;
    me.closing = true;
    await Promise.resolve();   // os eventos do mesmo instante (fim da viagem + adaptador) entram no último lote
    s = null; clearInterval(me.ticker); release('aovivo');
    say(message || WHY[reason]);
    await me.flight;
    if (!reason) return;
    try {
      const frames = me.retry ? [strip(me.retry)] : [];
      if (me.changed.size || me.events.length) frames.push(build(me));
      if (frames.length) await cloud.live('POST', path(me, 'frames'), { frames });
      me.retry = null; forget();
    } catch { keep(me); }
    await cloud.live('POST', path(me, 'end'), { reason }).catch(() => {});
  }
  // Saiu da conta: nada mais sai deste aparelho
  function drop(){
    if (s){ clearInterval(s.ticker); s = null; release('aovivo'); }
    forget(); say('');
  }

  /* ---- O que alimenta a transmissão ---- */
  engineOn('value', (k, v) => { if (!s) return; collect(k, v); tick(); });
  addEventListener('drive', e => event(e.detail.k, e.detail.v, e.detail.t));
  addEventListener('alert', e => event('alert', { k: e.detail.k, kind: e.detail.kind, v: value(e.detail.v) }));
  addEventListener('gpsfix', e => { const p = e.detail; if (s && consent()?.gps) s.gps = [p.lat, p.lon, Math.round(p.acc)]; });
  addEventListener('runend', () => { event('trip', 'end'); stop('trip_end'); });
  addEventListener('connected', () => {
    linked = true; probe();
    if (s){ s.lostAt = 0; need('aovivo', EXTRA); event('link', 'up'); }
    say('');
  });
  addEventListener('disconnected', e => {
    linked = false;
    if (!s) return paint();
    const lost = e.detail?.lost === true;
    event('link', lost ? 'lost' : 'down');
    if (lost) s.lostAt = Date.now(); else stop('disconnected');
    paint();
  });
  addEventListener('visibilitychange', () => { if (document.visibilityState !== 'hidden') probe(); });
  addEventListener('tab', e => { if (e.detail === 'conta' || e.detail === 'agente') probe(); });
  addEventListener('online', () => { probe(); if (s){ s.waitUntil = 0; tick(); paint(); } });
  addEventListener('offline', () => paint());
  addEventListener('pagehide', () => {
    if (!s) return;
    const frames = s.retry ? [strip(s.retry)] : [];
    if (s.changed.size || s.events.length) frames.push(build(s));
    if (!frames.length) return;
    cloud.beacon(path(s, 'frames'), { frames });
    s.retry = null;
  });
  addEventListener('cloud', () => {
    const st = cloud.state();
    if (s && st.user?.id !== s.owner) return drop();
    if (s && st.needsConsent) stop(null, 'Parou: aceite o termo em Minha conta.');
    if (!st.user) allowed.clear();   // o próximo login pergunta de novo
    probe();
    paint();
  });

  /* ---- Tela: a faixa do topo, só para quem entrou na conta ---- */
  function paint(){
    const st = cloud.state(), bar = $('liveBar');
    bar.hidden = !(st.available && st.user && (s || available()));
    if (bar.hidden) return;
    const waiting = s && (s.fails > 0 || navigator.onLine === false);
    const text = starting ? 'Ligando…'
      : s ? (waiting ? 'Sem conexão, tentando' : s.lostAt ? 'Adaptador caiu, para em 2 min' : 'Enviando')
      : note || (linked ? 'Desligado' : 'Desligado, conecte o adaptador');
    if ($('liveTxt').textContent !== text) $('liveTxt').textContent = text;   // leitor de tela só ouve mudança
    bar.className = 'livebar' + (s ? waiting || s.lostAt ? ' on wait' : ' on' : '');
    $('liveBtn').setAttribute('aria-pressed', !!s);
    // aria-disabled e não disabled: quem usa teclado ainda chega no botão e ouve o porquê
    $('liveBtn').setAttribute('aria-disabled', starting || (!s && !linked));
  }
  $('liveBtn').onclick = () => s ? stop('user') : start();
  cloud.ready.then(() => { probe(); paint(); recover(); });

  const refused = () => typeof allowed.get(cloud.state().user?.id) === 'number';
  return { start, stop, tick, probe, available, refused, active: () => !!s, flushed: () => s?.flight };
})();

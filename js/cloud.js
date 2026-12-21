/* ============ Nuvem: login por código, envio e links (opcional) ============ */
// Sem /api/health (github.io, python -m http.server) ou sem login, nada aqui aparece nem envia: o app
// fica como sempre foi. Contrato em docs/api.md. Carregar no index.html depois de js/main.js:
//   <script src="js/cloud.js"></script>
//
// ---- O que a interface precisa chamar (tudo em `cloud`; as funções async rejeitam com Error
//      de texto em pt-BR, com .code e .status) ----
//   cloud.ready                          Promise do health check (já roda ao carregar)
//   addEventListener('cloud', e => …)    e.detail é o mesmo objeto de cloud.state()
//   cloud.state()                        { available, user, consent, needsConsent, sending }
//       available false: não mostrar nada da nuvem. user null: mostrar o login.
//       needsConsent true: mostrar o termo (GPS e VIN desmarcados) antes de qualquer envio.
//   cloud.sendCode(email)                pede o código por e-mail
//   cloud.signIn(email, codigo)          entra
//   cloud.signOut()                      sai e apaga a fila não enviada (avisar se queue() não estiver vazia).
//       Não falha sem rede: sai neste aparelho na hora e encerra a sessão no servidor quando der.
//   cloud.setConsent({ gps, vin })       aceita o termo (dois booleanos)
//   cloud.sendLog()                      enfileira o log de comunicação        -> { clientId }
//   cloud.sendTrip(t0)                   enfileira uma viagem gravada          -> { clientId }
//   cloud.sendReport(chave)              chave de EXPORTS ('ficha', 'tudo'…)   -> { clientId }
//   cloud.queue()                        [{ clientId, kind, title, pending, error, tries, nextAt }]
//   cloud.retry(clientId) / cloud.discard(clientId) / cloud.flush()
//   cloud.items()                        { items, usage, limits }  ("Meus envios")
//   cloud.item(id) / cloud.deleteItem(id)
//   cloud.share(itemId, { days: 1|7|30, hideGps, hideVin })  -> { url, token, share } (url só aparece agora)
//   cloud.shares() / cloud.revoke(shareId)
//   cloud.downloadData()                 baixa tudo que está na nuvem
//   cloud.deleteAccount('APAGAR')        apaga conta, dados e links (o texto é o que o usuário digitou)
//   cloud.live / beacon / redact         usados só por js/live.js (ao vivo)
//   cloud.tokens() / createToken({ name, days, includeGps }) / revokeToken(id)   acesso de agente (js/agent.js)
// Gravações em arquivo (não dependem de login): recExportFile() e recImport(texto), em js/rec.js.
// "Apagar dados deste aparelho" (settings.js) também deve chamar cloud.signOut().
// share.html (página do link): um <div id="share"> e, DEPOIS dele (ou com defer), js/share.js, sem os outros
// scripts; CSP como a do index.html, noindex. Ao criar o arquivo, incluí-lo em FILES no sw.js.

const cloud = (() => {
  const KEY = 'elm327.cloud';                 // só id, e-mail e termo aceito; o token fica na memória
  const OUT_KEY = KEY + '.out';               // saiu sem rede: falta encerrar a sessão no servidor
  const VERSION = 2;                          // versão do termo (a 2 inclui o ao vivo e o acesso por agente)
  const BATCH = 400000;                       // bytes por envio (o servidor aceita 512 000)
  const MAX_REPORT = 500000;                  // medido como o banco mede (jsonbSize), não no JSON compacto
  const MAX_ITEM = 20 * 1024 * 1024;
  const MAX_CHUNKS = 2000;
  const LOG_LINES = 2000;
  const WRITES_PER_MIN = 50;                  // o limite é 60; sobra para os botões da tela
  const MAX_WAIT = 15 * 60000;

  const st = { available: false, user: null, consent: null, sending: false };
  let token = null, verified = false, pausedUntil = 0, job = null, timer = null, writes = [];

  /* ---- Estado ---- */
  const consentOk = () => st.consent?.version === VERSION;
  const snapshot = () => ({ available: st.available, user: st.user && { ...st.user },
    consent: st.consent && { ...st.consent }, needsConsent: !!st.user && !consentOk(), sending: st.sending });
  const emit = () => dispatchEvent(new CustomEvent('cloud', { detail: snapshot() }));
  function remember(){
    try {
      if (st.user) localStorage.setItem(KEY, JSON.stringify({ user: st.user, consent: st.consent }));
      else localStorage.removeItem(KEY);
    } catch {}
  }
  const cleanUser = u => u && typeof u.id === 'string' && u.id ? { id: u.id.slice(0, 100), email: String(u.email || '').slice(0, 254) } : null;
  const cleanConsent = c => c && typeof c === 'object' ? { gps: c.gps === true, vin: c.vin === true, version: +c.version || 0 } : null;
  function recall(){
    try {
      const o = JSON.parse(localStorage.getItem(KEY) || 'null'), user = cleanUser(o?.user);
      return user ? { user, consent: cleanConsent(o.consent) } : null;
    } catch { return null; }
  }
  function setUser(u){
    const user = cleanUser(u);
    if (user?.id !== st.user?.id){
      token = null; st.consent = null;
      // Saiu ou trocou de conta: a chave própria da IA (byok.js) não fica para o próximo
      if (st.user && typeof byok !== 'undefined') byok.clear();
    }
    st.user = user;
    remember();
  }

  /* ---- HTTP ---- */
  const fail = (status, code, message, retry) => Object.assign(new Error(message), { status, code, retry });
  // free: o ao vivo tem cota própria no servidor e não conta no freio da fila de envio
  async function http(method, path, body, bearer, { free, keepalive } = {}){
    const headers = {};
    if (method !== 'GET') headers['Content-Type'] = 'application/json';
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    if (method !== 'GET' && !free) writes.push(Date.now());
    let r;
    try { r = await fetch('/api/' + path, { method, headers, cache: 'no-store', credentials: 'same-origin', keepalive,
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }); }
    catch { throw fail(0, 'network', 'Sem conexão com o servidor.'); }
    let data = null;
    try { data = await r.json(); } catch {}
    if (r.ok) return data;
    throw fail(r.status, data?.error?.code || 'http_' + r.status, data?.error?.message || 'Erro ' + r.status + ' no servidor.',
      +r.headers.get('retry-after') || 0);
  }
  const jwtSub = t => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub; } catch { return null; } };
  function logout(){ setUser(null); emit(); return fail(401, 'unauthorized', 'Faça login de novo.'); }
  async function freshToken(owner){
    let t;
    try { t = (await http('GET', 'auth/token')).token; }
    catch (e) { if (e.status === 401) throw logout(); throw e; }
    // Outra aba pode ter entrado com outra conta: nada deste usuário vai com o token daquela
    if (jwtSub(t) !== owner){
      setUser((await http('GET', 'auth/get-session'))?.user);
      emit();
      throw fail(401, 'account_changed', 'A conta mudou em outra aba.');
    }
    return token = t;
  }
  async function api(method, path, body, opts){
    const owner = st.user?.id;
    if (!owner) throw fail(401, 'unauthorized', 'Faça login primeiro.');
    const t = token || await freshToken(owner);
    let res;
    try { res = await http(method, path, body, t, opts); }
    catch (e) {
      if (e.status === 503 && e.code === 'auth_unavailable'){ st.available = false; emit(); }
      if (e.status !== 401) throw e;
      token = null;
      res = await http(method, path, body, await freshToken(owner), opts);
    }
    return res;
  }

  /* ---- Privacidade: o cliente retira GPS e VIN antes de enfileirar (e de novo antes de enviar) ---- */
  // Mesmas regras de api/_lib/privacy.js, que continua sendo a rede de segurança
  const GPS_KEY = /^(lat|lon|lng|latitude|longitude)$/i;
  const VIN_KEY = /(^|[^a-z])(vin|chassi)($|[^a-z])/i;
  const VIN_TEXT = /(?<![A-Z0-9])(?=[A-HJ-NPR-Z0-9]{0,16}[G-Z])(?=(?:[A-Z]*[0-9]){3})[A-HJ-NPR-Z0-9]{17}(?![A-Z0-9])/g;
  const VIN_REPLY = /←.*49\s?02/;
  const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;
  // O VIN que o app já leu sai mesmo que não tenha a "cara" que a expressão acima procura
  const knownVins = () => [ficha?.veiculo?.['Chassi (VIN)'], typeof insp !== 'undefined' ? insp.data?.chassi : null]
    .filter(v => typeof v === 'string' && VIN_RE.test(v));
  const vinValue = v => v !== null && v !== '' && !(typeof v === 'string' && /^não informado/i.test(v));
  // O Postgres recusa o caractere NUL (adaptadores clones às vezes mandam 0x00): sai sempre, com ou sem termo
  const noNul = s => s.includes('\0') ? s.replace(/\0/g, '') : s;
  function scrub(value, consent, vins = knownVins(), vinText = VIN_TEXT){
    if (typeof value === 'string'){
      value = noNul(value);
      if (!consent.gps && value === 'g:pos') return null;
      if (consent.vin) return value;
      if (VIN_REPLY.test(value)) return '[resposta com VIN oculta]';
      return vins.reduce((s, v) => s.replace(new RegExp(v, vinText.flags), '[VIN oculto]'), value).replace(vinText, '[VIN oculto]');
    }
    if (Array.isArray(value))
      return value.filter(v => consent.gps || !(v === 'g:pos' || (Array.isArray(v) && v[1] === 'g:pos'))).map(v => scrub(v, consent, vins, vinText));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([k]) => consent.gps || !(GPS_KEY.test(k) || k === 'g:pos'))
      .map(([k, v]) => [noNul(k), !consent.vin && VIN_KEY.test(k) && vinValue(v) ? null : scrub(v, consent, vins, vinText)]));
  }
  // Para a IA saem sempre os dois, sem olhar o termo, e o VIN também quando digitado em minúsculas
  const aiScrub = v => scrub(v, { gps: false, vin: false }, knownVins(), new RegExp(VIN_TEXT.source, 'gi'));
  function scrubMeta(meta, consent){
    const m = { ...meta, title: scrub(meta.title, consent) };
    if (m.carLabel) m.carLabel = scrub(m.carLabel, consent);
    if (!consent.vin) delete m.vin;
    return m;
  }

  /* ---- Fila (store "outbox" do IndexedDB, criada em rec.js): uma entrada por pedaço ---- */
  const range = (owner, clientId) => IDBKeyRange.bound([owner, clientId, 0], [owner, clientId, Infinity]);
  const outbox = {
    all: async () => (await recTx(['outbox'], 'readonly', tx => tx.objectStore('outbox').getAll())).filter(e => e.owner === st.user?.id),
    replace: (owner, clientId, entries) => recTx(['outbox'], 'readwrite', tx => {
      const s = tx.objectStore('outbox'); s.delete(range(owner, clientId)); for (const e of entries) s.put(e);
    }),
    // Só atualiza o que ainda existe: quem descartou durante o envio não vê a entrada voltar
    patch: (entries, changes) => recTx(['outbox'], 'readwrite', tx => {
      const s = tx.objectStore('outbox');
      for (const e of entries){
        const r = s.get([e.owner, e.clientId, e.seq]);
        r.onsuccess = () => { if (r.result && r.result.createdAt === e.createdAt) s.put(Object.assign(r.result, changes)); };
      }
    }),
    remove: e => recTx(['outbox'], 'readwrite', tx => {
      const s = tx.objectStore('outbox'), key = [e.owner, e.clientId, e.seq], r = s.get(key);
      r.onsuccess = () => { if (r.result && r.result.createdAt === e.createdAt) s.delete(key); };
    }),
    drop: (owner, clientId) => recTx(['outbox'], 'readwrite', tx => tx.objectStore('outbox').delete(range(owner, clientId))),
    wipe: owner => recTx(['outbox'], 'readwrite', tx => tx.objectStore('outbox').delete(IDBKeyRange.bound([owner], [owner, []])))
  };

  const size = v => enc.encode(JSON.stringify(v)).length;
  // Bytes como o banco conta (octet_length do texto do jsonb, que põe espaço depois de cada , e : fora das
  // strings). Um relatório de 500 KB compacto pode passar de 512 000 lá. Mesma conta de jsonbTextBytes na api.
  function jsonbSize(v){
    const text = JSON.stringify(v);
    let extra = 0, inString = false;
    for (let i = 0; i < text.length; i++){
      const c = text.charCodeAt(i);
      if (inString){ if (c === 92) i++; else if (c === 34) inString = false; }
      else if (c === 34) inString = true;
      else if (c === 44 || c === 58) extra++;
    }
    return enc.encode(text).length + extra;
  }
  // Junta pedaços pequenos até BATCH bytes. Mede antes de retirar GPS/VIN: assim o número (seq) de
  // cada envio não muda se o termo mudar, e reenviar substitui em vez de duplicar.
  function batches(list){
    const out = []; let cur = [], n = 0;
    for (const x of list){
      const b = size(x) + 1;
      if (cur.length && n + b > BATCH){ out.push(cur); cur = []; n = 0; }
      cur.push(x); n += b;
    }
    if (cur.length) out.push(cur);
    return out;
  }
  // O corte em 60 pode partir um emoji ao meio: a metade solta vira U+FFFD (o tamanho não muda)
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
  const wellFormed = s => s.toWellFormed ? s.toWellFormed() : s.replace(LONE, '\uFFFD');
  const carName = id => wellFormed(profName(id).slice(0, 60));
  const stamp = t => new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const currentVin = () => knownVins()[0];
  function needSend(){
    if (!st.available) throw fail(503, 'auth_unavailable', 'A nuvem não está disponível aqui.');
    if (!st.user) throw fail(401, 'unauthorized', 'Faça login primeiro.');
    if (!consentOk()) throw fail(403, 'consent_required', 'Aceite o termo antes de enviar.');
  }
  async function enqueue(clientId, meta, bodies){
    needSend();
    if (!bodies.length) throw fail(400, 'empty', 'Não há nada para enviar.');
    const owner = st.user.id, consent = st.consent, createdAt = Date.now();
    let total = 0;
    const entries = bodies.map((raw, seq) => {
      const body = scrub(raw, consent);
      total += jsonbSize(body);
      return { owner, clientId, seq, createdAt, meta: scrubMeta(meta, consent), body, itemId: null, tries: 0, nextAt: 0, error: null };
    });
    if (total > MAX_ITEM || entries.length > MAX_CHUNKS) throw fail(413, 'item_too_large', 'Este envio passou do tamanho máximo (20 MB).');
    await outbox.replace(owner, clientId, entries);
    emit();
    flush();
    return { clientId };
  }

  async function sendLog(){
    needSend();
    const linhas = logLines.slice(-LOG_LINES), now = Date.now();
    return enqueue('log:' + now, { kind: 'log', title: 'Log de comunicação · ' + stamp(now), carLabel: carName(), vin: currentVin(),
      startedAt: new Date(now).toISOString() }, batches(linhas).map(l => ({ linhas: l })));
  }
  async function sendTrip(t0){
    needSend();
    if (tripRec.id === t0) throw fail(400, 'trip_open', 'Esta viagem ainda está sendo gravada. Encerre antes de enviar.');
    const [meta, chunks] = await recTx(['trips', 'chunks'], 'readonly', tx => {
      const m = tx.objectStore('trips').get(t0), c = tx.objectStore('chunks').getAll(chunkRange(t0));
      return { get result(){ return [m.result, c.result]; } };
    });
    if (!meta) throw fail(404, 'not_found', 'Esta viagem não tem leituras gravadas.');
    // Um pedaço local grande demais (aba suspensa) é dividido; os normais se juntam
    const samples = chunks.flatMap(c => c.s);
    return enqueue('trip:' + t0, { kind: 'trip', title: 'Viagem · ' + stamp(t0), carLabel: carName(meta.car),
      startedAt: new Date(t0).toISOString() }, batches(samples).map(s => ({ s })));
  }
  async function sendReport(key){
    needSend();
    if (key === 'log') return sendLog();
    if (!Object.hasOwn(EXPORTS, key)) throw fail(400, 'invalid_request', 'Relatório desconhecido.');
    const report = JSON.parse(JSON.stringify(pack(key))), now = Date.now();
    if (jsonbSize(scrub(report, st.consent)) > MAX_REPORT) throw fail(413, 'payload_too_large', 'Relatório grande demais para a nuvem. Envie uma tela por vez ou baixe o JSON.');
    return enqueue('report:' + key + ':' + now, { kind: 'report', title: (EXPORTS[key][0] + ' · ' + stamp(now)).slice(0, 120),
      carLabel: carName(), vin: currentVin(), startedAt: new Date(now).toISOString() }, [report]);
  }

  /* ---- Envio ---- */
  function throttled(){
    const now = Date.now();
    writes = writes.filter(t => now - t < 60000);
    if (writes.length < WRITES_PER_MIN) return false;
    pausedUntil = writes[0] + 60000;
    return true;
  }
  async function refreshConsent(){
    const r = await api('GET', 'consent');
    st.consent = cleanConsent(r.consent); remember();
  }
  async function drain(){
    if (!st.available || !st.user || pausedUntil > Date.now()) return;
    const owner = st.user.id;
    const entries = (await outbox.all()).filter(e => !e.error).sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
    if (!entries.length) return;
    await refreshConsent();                    // pode ter mudado em outro aparelho
    if (!consentOk()){ emit(); return; }
    st.sending = true; emit();
    const skip = new Set(), ids = new Map();
    for (const e of entries){
      if (skip.has(e.clientId)) continue;
      if (e.nextAt > Date.now()){ skip.add(e.clientId); continue; }
      if (st.user?.id !== owner || !consentOk() || throttled()) break;
      const same = entries.filter(x => x.clientId === e.clientId);
      try {
        let id = e.itemId || ids.get(e.clientId);
        if (!id){
          id = (await api('POST', 'items', { clientId: e.clientId, ...scrubMeta(e.meta, st.consent) })).item.id;
          ids.set(e.clientId, id);
          await outbox.patch(same, { itemId: id });
        }
        await api('PUT', 'items/' + encodeURIComponent(id) + '/chunks/' + e.seq, scrub(e.body, st.consent));
        await outbox.remove(e);
      } catch (err) {
        const s = err.status;
        if (s === 401 || s === 503 && err.code === 'auth_unavailable') break;   // a fila fica para depois
        if (s === 403 && err.code === 'consent_required'){ st.consent = null; remember(); break; }
        if (s === 404){ await outbox.drop(owner, e.clientId); skip.add(e.clientId); continue; }   // item apagado
        if (s >= 400 && s < 500 && s !== 429){   // definitivo: não repete sozinho
          await outbox.patch(same, { error: err.message }); skip.add(e.clientId); continue;
        }
        const wait = s === 429 && err.retry ? err.retry * 1000 : Math.min(MAX_WAIT, 5000 * 2 ** e.tries);
        if (s === 429) pausedUntil = Date.now() + wait;
        await outbox.patch([e], { tries: e.tries + 1, nextAt: Date.now() + wait });
        break;
      }
    }
  }
  // Acorda de novo quando vencer a espera (no máximo em 60 s) enquanto houver o que enviar
  async function schedule(){
    clearTimeout(timer); timer = null;
    if (!st.available || !st.user || !consentOk()) return;
    const waiting = (await outbox.all()).filter(e => !e.error);
    if (!waiting.length) return;
    const next = Math.max(pausedUntil, Math.min(...waiting.map(e => e.nextAt)));
    timer = setTimeout(flush, Math.min(60000, Math.max(1000, next - Date.now())));
  }
  function flush(){
    if (!job) job = drain()
      // Sem rede não vira linha no log (ele é o que o usuário envia) nem nova tentativa a cada segundo
      .catch(e => { pausedUntil = Date.now() + 30000; if (e.status !== 0) log('⚠ Envio para a nuvem: ' + e.message); })
      .then(schedule).catch(() => {})
      .finally(() => { job = null; if (st.sending){ st.sending = false; emit(); } });
    return job;
  }

  async function queue(){
    const groups = new Map();
    for (const e of await outbox.all()){
      let g = groups.get(e.clientId);
      if (!g) groups.set(e.clientId, g = { clientId: e.clientId, kind: e.meta.kind, title: e.meta.title, pending: 0, error: null, tries: 0, nextAt: 0 });
      g.pending++; g.error ||= e.error; g.tries = Math.max(g.tries, e.tries); g.nextAt = Math.max(g.nextAt, e.nextAt);
    }
    return [...groups.values()];
  }
  async function retry(clientId){
    await outbox.patch((await outbox.all()).filter(e => e.clientId === clientId), { error: null, tries: 0, nextAt: 0 });
    emit();
    return flush();
  }
  async function discard(clientId){
    if (st.user) await outbox.drop(st.user.id, clientId);
    emit();
  }

  /* ---- Sessão e termo ---- */
  const pendingOut = () => { try { return localStorage.getItem(OUT_KEY) === '1'; } catch { return false; } };
  function setPendingOut(on){ try { if (on) localStorage.setItem(OUT_KEY, '1'); else localStorage.removeItem(OUT_KEY); } catch {} }
  async function endSession(){
    try { await http('POST', 'auth/sign-out', {}); }
    catch (e) { if (e.status !== 401) throw e; }
    setPendingOut(false);
  }
  async function start(){
    const cached = recall();
    try {
      // O GitHub Pages não tem API: nem pergunta, para não deixar um 404 no console
      if ((location.hostname || '').endsWith('.github.io')) throw fail(404, 'not_found', '');
      const h = await http('GET', 'health');
      if (h?.ok !== true) throw fail(404, 'not_found', '');
      st.available = true;
      if (pendingOut()) await endSession();   // antes do get-session: o cookie antigo não pode fazer voltar
      setUser((await http('GET', 'auth/get-session'))?.user);
      verified = true;
      if (st.user){
        st.consent ||= cached?.user.id === st.user.id ? cached.consent : null;
        await refreshConsent();
      }
    } catch (e) {
      // Sem rede (na garagem): quem já tinha entrado continua podendo enfileirar
      if (e.status === 0 || e.status >= 500 && e.status !== 503){
        if (cached && !verified){ st.available = true; st.user = cached.user; st.consent = cached.consent; }
      } else if (e.status !== 401){ st.available = false; }
    }
    emit();
    if (st.user) flush();
    return st.available;
  }

  function needCloud(){ if (!st.available) throw fail(503, 'auth_unavailable', 'A nuvem não está disponível aqui.'); }
  async function sendCode(email){
    needCloud();
    await http('POST', 'auth/email-otp/send-verification-otp', { email, type: 'sign-in' });
  }
  async function signIn(email, otp){
    needCloud();
    const r = await http('POST', 'auth/sign-in/email-otp', { email, otp: String(otp).trim() });
    setUser(r.user); token = null; verified = true;
    setPendingOut(false);
    await refreshConsent().catch(() => {});   // já entrou; o envio lê o termo de novo
    emit();
    flush();
    return snapshot().user;
  }
  async function forget(){
    const owner = st.user?.id;
    setUser(null); pausedUntil = 0; clearTimeout(timer); timer = null;
    if (owner) await outbox.wipe(owner).catch(() => {});
    emit();
  }
  async function signOut(){
    if (!st.user) return;
    setPendingOut(true);
    await forget();                           // primeiro este aparelho; o servidor pode esperar
    await endSession().catch(() => {});
  }
  async function setConsent({ gps, vin }){
    needCloud();
    const r = await api('PUT', 'consent', { gps: gps === true, vin: vin === true, version: VERSION });
    st.consent = cleanConsent(r.consent); remember(); emit();
    flush();
    return { ...st.consent };
  }

  /* ---- Meus envios, links e conta ---- */
  const id = v => encodeURIComponent(v);
  const items = () => api('GET', 'items');
  const item = itemId => api('GET', 'items/' + id(itemId));
  async function deleteItem(itemId){
    await api('DELETE', 'items/' + id(itemId));
    for (const e of await outbox.all()) if (e.itemId === itemId) await outbox.drop(e.owner, e.clientId);
    emit();
  }
  async function share(itemId, { days = 7, hideGps = true, hideVin = true } = {}){
    const r = await api('POST', 'items/' + id(itemId) + '/shares', { days, hideGps, hideVin });
    // No fragmento (#) o token não vai para o servidor, logs nem cache
    return { ...r, url: new URL('share.html', location.href).href + '#t=' + r.token };
  }
  const shares = async () => (await api('GET', 'shares')).shares;
  const revoke = shareId => api('DELETE', 'shares/' + id(shareId));
  async function downloadData(){
    const data = await api('GET', 'account/export');
    for (const it of data.items)
      for (const c of it.chunks) c.body = (await api('GET', 'items/' + id(it.id) + '/chunks/' + c.seq)).body;
    download('elm327-meus-dados-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(data), 'application/json');
    return data;
  }
  async function deleteAccount(confirmText){
    await api('DELETE', 'account', { confirm: confirmText });
    await forget();
  }

  /* ---- Ao vivo (live.js) e tokens de agente (agent.js) ---- */
  const liveCall = (method, path, body) => api(method, path, body, { free: true });
  // Ao fechar a aba não dá para renovar o token nem esperar: vai com o que houver
  function beacon(path, body){ if (token) http('POST', path, body, token, { free: true, keepalive: true }).catch(() => {}); }
  // No ao vivo o VIN nunca sai, nem com o termo
  const redact = v => scrub(v, { gps: st.consent?.gps === true, vin: false });
  const tokens = async () => (await api('GET', 'tokens')).tokens;
  const createToken = ({ name, days, includeGps }) => api('POST', 'tokens', { name, days, includeGps: includeGps === true });
  const revokeToken = tokenId => api('DELETE', 'tokens/' + id(tokenId));

  addEventListener('online', () => (verified && !pendingOut() ? Promise.resolve() : start()).then(() => { pausedUntil = 0; flush(); }));
  const ready = start();

  return { ready, state: snapshot, sendCode, signIn, signOut, setConsent, sendLog, sendTrip, sendReport, queue, retry, discard, flush,
    items, item, deleteItem, share, shares, revoke, downloadData, deleteAccount,
    live: liveCall, ai: liveCall, aiScrub, beacon, redact, carName: () => redact(carName()), tokens, createToken, revokeToken };
})();

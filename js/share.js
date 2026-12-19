/* ============ Página do link: share.html#t=<token> ============ */
// Página pública, só de leitura, sem login e sem o resto do app: o share.html só precisa de um
// elemento com id="share" e deste script. Tudo que vem da API é conteúdo de quem enviou: passa por esc().
const shareView = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KINDS = { log: 'Log de comunicação', trip: 'Viagem gravada', report: 'Relatório' };
  const NAMES = { p04: 'Carga do motor (%)', p05: 'Temperatura da água (°C)', p06: 'Ajuste curto (%)', p07: 'Ajuste longo (%)', p0B: 'Pressão no coletor (kPa)',
    p0C: 'Giro (rpm)', p0D: 'Velocidade (km/h)', p0F: 'Temperatura do ar (°C)', p11: 'Borboleta (%)', p14: 'Sonda lambda 1 (V)', p15: 'Sonda lambda 2 (V)',
    atrv: 'Bateria (V)', 'c:lph': 'Consumo (L/h)', 'c:kml': 'Consumo (km/L)', 'c:gspd': 'Velocidade pelo GPS (km/h)' };
  const date = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let run = 0;   // trocar o #t= no meio do carregamento abandona o anterior

  async function open(body){
    for (let tries = 0; ; tries++){
      let r;
      try { r = await fetch('/api/share/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify(body) }); }
      catch { throw new Error('Sem conexão. Verifique a internet e recarregue a página.'); }
      if (r.status === 429 && tries < 3){ await wait((+r.headers.get('retry-after') || 30) * 1000); continue; }
      if (r.status === 404) throw Object.assign(new Error('Ele pode ter vencido, ter sido revogado ou estar digitado errado. Peça um link novo para quem enviou.'), { gone: true });
      if (!r.ok) throw new Error('Não consegui abrir o link (erro ' + r.status + ').');
      return r.json();
    }
  }

  function tripHtml(chunks){
    const stats = new Map(); let gps = 0, events = 0, t0 = Infinity, t1 = -Infinity;
    for (const c of chunks) for (const x of Array.isArray(c?.s) ? c.s : []){
      if (!Array.isArray(x)) continue;
      const [t, k, v] = x;
      if (typeof t === 'number'){ t0 = Math.min(t0, t); t1 = Math.max(t1, t); }
      if (k === 'g:pos'){ gps++; continue; }
      if (String(k).startsWith('e:')){ events++; continue; }
      const n = Number(v);
      if (v === null || v === '' || !isFinite(n)) continue;
      const s = stats.get(k) || { n: 0, min: n, max: n, sum: 0 };
      s.n++; s.sum += n; s.min = Math.min(s.min, n); s.max = Math.max(s.max, n); stats.set(k, s);
    }
    const num = n => esc(n.toLocaleString('pt-BR', { maximumFractionDigits: 2 }));
    return '<p>Duração: ' + (t1 > t0 ? Math.round((t1 - t0) / 60000) : 0) + ' min · ' + events + ' evento(s) de direção · ' +
      (gps ? gps + ' pontos de GPS (no arquivo JSON)' : 'sem trajeto de GPS') + '</p>' +
      '<div class="tw"><table><tr><th>Sensor</th><th>mín.</th><th>média</th><th>máx.</th><th>leituras</th></tr>' +
      [...stats].map(([k, s]) => '<tr><td>' + esc(Object.hasOwn(NAMES, k) ? NAMES[k] : k) + '</td><td>' + num(s.min) + '</td><td>' + num(s.sum / s.n) +
        '</td><td>' + num(s.max) + '</td><td>' + s.n + '</td></tr>').join('') + '</table></div>';
  }
  function contentHtml(item, chunks){
    if (item.kind === 'trip') return tripHtml(chunks);
    const text = item.kind === 'log' ? chunks.flatMap(c => Array.isArray(c?.linhas) ? c.linhas : []).join('\n')
      : chunks.map(c => JSON.stringify(c, null, 2)).join('\n');
    return '<pre tabindex="0" role="region" aria-label="Conteúdo do envio">' + esc(text) + '</pre>';
  }
  function save(data){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = 'elm327-compartilhado.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function show(el){
    const mine = ++run;
    const say = html => { if (mine === run) el.innerHTML = html; };
    const token = new URLSearchParams(location.hash.slice(1)).get('t') || '';
    const fail = text => say('<h1>Este link não está disponível</h1><p role="alert">' + esc(text) + '</p>');
    if (!/^[\w-]{43}$/.test(token)){ fail('O endereço está incompleto. Peça o link inteiro para quem enviou.'); return; }
    say('<p role="status">Abrindo o envio…</p>');
    try {
      const head = await open({ token }), chunks = [];
      for (const c of head.chunks){
        if (mine !== run) return;
        chunks.push((await open({ token, seq: c.seq })).body);
      }
      const item = head.item;
      say('<h1>' + esc(item.title) + '</h1><p>' + [KINDS[item.kind] || item.kind, item.carLabel, date(item.startedAt || item.createdAt),
        item.vin && 'VIN ' + item.vin].filter(Boolean).map(esc).join(' · ') + '</p>' +
        '<p>Link válido até ' + esc(date(head.expiresAt)) + '.</p>' + contentHtml(item, chunks) +
        '<p><button type="button" data-save>Baixar JSON</button></p>');
      if (mine !== run) return;
      el.onclick = e => { if (e.target.closest('[data-save]')) save({ item, chunks }); };
    } catch (e) { if (e.gone) fail(e.message); else say('<h1>Não consegui abrir o envio</h1><p role="alert">' + esc(e.message) + '</p>'); }
  }

  const el = document.getElementById('share');
  if (el){ addEventListener('hashchange', () => show(el)); show(el); }
  return { show };
})();

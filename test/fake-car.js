// ELM327 + carro de mentira para testar a conversa sem adaptador. O tempo corre 100× mais rápido.
// Diferente do js/demo.js (que sempre responde na hora), aqui dá para reproduzir o que acontece no carro:
// central lenta, linha K que exige 5 s de silêncio, chave desligada, respostas coladas ou em pedaços.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const SPEED = 100;
const root = process.env.APP_ROOT || path.join(__dirname, '..');
const stub = () => new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : stub()),
  set: () => true, apply: () => stub(), construct: () => stub(),
});

// Carrega o app num relógio acelerado. Cada chamada é uma página nova
function loadApp(saved = {}){
  const t0 = Date.now(), now = () => t0 + (Date.now() - t0) * SPEED;
  class FastDate extends Date { constructor(...a){ a.length ? super(...a) : super(now()); } static now(){ return now(); } }
  const on = {}, disk = { ...saved };
  const ctx = {
    console, TextEncoder, TextDecoder, Promise, Event, Date: FastDate, performance: { now },
    CustomEvent: class extends Event { constructor(t, o){ super(t); this.detail = o?.detail; } },
    setTimeout: (f, ms = 0) => setTimeout(f, ms / SPEED), clearTimeout, setInterval() {}, clearInterval() {}, requestAnimationFrame() {},
    devicePixelRatio: 1, document: stub(), navigator: { userAgent: '' }, location: { hash: '' }, indexedDB: {}, Notification: {},
    localStorage: { getItem: k => disk[k] ?? null, setItem(k, v){ disk[k] = v; }, removeItem(k){ delete disk[k]; } },
    addEventListener: (t, f) => (on[t] ||= []).push(f), dispatchEvent: e => (on[e.type] || []).forEach(f => f(e)),
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['config', 'engine', 'core']) vm.runInContext(fs.readFileSync(path.join(root, 'js', f + '.js'), 'utf8'), ctx, { filename: f + '.js' });
  const run = c => vm.runInContext(c, ctx);
  return {
    run, disk, now, sleep: ms => new Promise(r => setTimeout(r, ms / SPEED)),
    async connect(car){ ctx.__car = car(now); await run('connect(async () => __car)'); run("need('simples', ['p05', 'atrv', 'p0C', 'p0D'])"); return ctx.__car; },
    disconnect: () => run('disconnect(true)'),
    value: k => run('fresh(' + JSON.stringify(k) + ', 6000)'),
    pids: () => run('state.pids ? state.pids.size : null'),
    log: () => run("logLines.join('\\n')"),
    // Espera a condição por até ms (do relógio acelerado)
    async until(f, ms){ const end = now() + ms; while (now() < end){ if (f()) return true; await new Promise(r => setTimeout(r, 2)); } return !!f(); },
  };
}

/* proto: '5' (KWP rápido, linha K) ou '6' (CAN) · silent: quantos pedidos a central ignora depois de abrir a comunicação
   mute: quantas sessões ela passa sem responder nada
   searchMs: demora da busca automática · glue: cola o aviso na mesma linha · nul: manda 0x00 no meio
   chunk: tamanho dos pedaços da notificação BLE · noList: não responde 0100 · cut: corta respostas CAN de vários quadros */
function fakeCar(o = {}){
  o = { proto: '5', silent: 0, mute: 0, searchMs: 900, chunk: 20, latency: 120, ...o };
  return now => {
    const kline = o.proto === '5', PID = { '05': '7B', '0C': '0C80', '0D': '28', '0B': '21', '0F': '45' };
    const car = { key: o.key !== false, sent: [], stopped: 0, kind: 'Fake', name: 'OBDII', meta: {}, gatt: null };
    let cb = () => {}, auto = true, sel = '0', open = false, busHeard = -1e9, ignore = 0, job = null, dead = false;
    const map = '4100' + '183B8000';   // 04 05 0B 0C 0D 0F 10 11 (com o 0D; a lista termina aqui)
    const reply = (lines, ms) => {
      let txt = lines.join('\r') + '\r\r>';
      if (o.glue) txt = txt.replace(/(SEARCHING\.\.\.|BUS INIT: \.\.\.OK|BUS INIT: OK)\r/g, '$1');
      if (o.nul) txt = txt.replace(/41/, '4\x001');
      job = setTimeout(() => { job = null; for (let i = 0; i < txt.length && !dead; i += o.chunk) cb(txt.slice(i, i + o.chunk)); }, ms / SPEED);
    };
    // A central aceita abrir a comunicação? Na linha K só depois de 5 s sem ouvir nada
    const opens = p => { const ok = car.key && p === o.proto && (!kline || now() - busHeard > 5000); if (ok){ open = true; ignore = o.mute-- > 0 ? 1e9 : o.silent; } if (kline && car.key) busHeard = now(); return ok; };
    function obd(q){
      const pre = [];
      let ms = o.latency;
      if (!open){
        if (auto){
          pre.push('SEARCHING...'); ms = car.key ? o.searchMs : 5000;
          if (!opens(o.proto)){
            if (kline && car.key) busHeard = now() + 4500;   // a busca cutuca a linha K até o fim, então não conta como silêncio
            return reply([...pre, 'UNABLE TO CONNECT'], 5400);
          }
          if (kline) pre.push('OK');
        } else if (/[345]/.test(sel)){
          if (!opens(sel)) return reply(['BUS INIT: ERROR'], sel === '5' ? 400 : 2500);
          pre.push('BUS INIT: OK'); ms = 400;
        } else if (!opens(sel)) return reply(['CAN ERROR'], 50);
      }
      if (!car.key) return reply(['NO DATA'], 200);
      busHeard = now();
      if (ignore > 0){ ignore--; return reply([...pre, 'NO DATA'], ms); }
      const ps = q.startsWith('01') ? q.slice(2).match(/../g) : [];   // 03 e 07: NO DATA = nenhum código
      if (q === '0100') return reply(o.noList ? [...pre, 'NO DATA'] : [...pre, map], ms);
      if (kline && ps.length > 1) return reply(['NO DATA'], ms);
      let hex = '41'; for (const p of ps) if (PID[p]) hex += p + PID[p];
      if (hex === '41') return reply([...pre, 'NO DATA'], ms);
      if (hex.length > 14){
        const l = [(hex.length / 2).toString(16).toUpperCase().padStart(3, '0'), '0:' + hex.slice(0, 12)];
        for (let i = 12, k = 1; i < hex.length; i += 14, k++) l.push(k + ':' + hex.slice(i, i + 14).padEnd(14, '0'));
        return reply(o.cut ? l.slice(0, 2) : l, ms);
      }
      return reply([...pre, hex], ms);
    }
    Object.assign(car, {
      onData: f => cb = f, close(){ dead = true; clearTimeout(job); },
      // Desligar a chave derruba a comunicação; religar deixa a central pronta
      setKey(on){ car.key = on; open = false; busHeard = -1e9; },
      async send(str){
        const c = str.trim(); car.sent.push([now(), c]);
        if (job){ clearTimeout(job); job = null; car.stopped++; return reply(['STOPPED'], 20); }   // o ELM real para o que estava fazendo
        if (c === 'ATRV') return reply(['13.0V'], 60);
        if (c === 'ATI' || c === 'ATZ') return reply(['ELM327 v1.5'], 60);
        if (c.startsWith('ATSP')){ sel = c.slice(4); auto = sel === '0'; open = false; return reply(['OK'], 60); }
        if (c === 'ATDPN') return reply([(auto ? 'A' : '') + (open || auto ? o.proto : sel)], 60);
        if (c.startsWith('AT')) return reply(['OK'], 60);
        return obd(c);
      },
    });
    return car;
  };
}
module.exports = { loadApp, fakeCar };

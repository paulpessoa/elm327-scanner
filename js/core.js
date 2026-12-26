const $ = id => document.getElementById(id);
const enc = new TextEncoder(), dec = new TextDecoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const hex2 = n => n.toString(16).toUpperCase().padStart(2, '0');

/* ============ Ambiente ============ */
const env = { ble: false, serial: false };
function envCheck(){
  const pp = document.permissionsPolicy || document.featurePolicy;
  const allowed = f => { try { return pp ? pp.allowsFeature(f) : true; } catch { return true; } };
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua);
  const samsung = /SamsungBrowser/i.test(ua), webview = /; wv\)/.test(ua);
  env.ble = !!navigator.bluetooth && allowed('bluetooth');
  env.serial = !!navigator.serial && allowed('serial');
  const msg = [];
  if (!isSecureContext) msg.push('A página precisa abrir em HTTPS (ou localhost) para acessar o Bluetooth.');
  if (samsung) msg.push('Você está no <b>Samsung Internet</b>, que não tem Bluetooth na web. Abra este endereço no <b>Chrome</b> (copie o link ou use o menu → “Abrir em outro navegador”). Se instalou o app pela Samsung Internet, instale de novo pelo Chrome.');
  else if (webview) msg.push('Esta página abriu dentro de outro app (WhatsApp, Instagram…), que não libera o Bluetooth. Abra o link no <b>Chrome</b>.');
  else if (ios && !navigator.bluetooth) msg.push('O Safari do iPhone e do iPad não tem Bluetooth na web. Use o navegador <b>Bluefy</b> (só com adaptador BLE), um Android ou um computador com Chrome.');
  else if (!navigator.bluetooth && !navigator.serial) msg.push('Este navegador não suporta Bluetooth na web. Use o <b>Chrome</b> ou o <b>Edge</b>.');
  else if (navigator.bluetooth && !allowed('bluetooth')) msg.push('O Bluetooth está bloqueado porque esta página está embutida em outra (iframe). Abra o link direto no Chrome, por exemplo pelo GitHub Pages.');
  $('banner').innerHTML = msg.map(m => '<p>' + m + '</p>').join('');
  setConnected(false);
}

/* ============ Transporte ============ */
const BLE_SERVICES = [0xffe0, 0xfff0, 0x18f0, 0xae30, 'e7810a71-73ae-499d-8c15-faa9aef0c3f2'];
const SPP = '00001101-0000-1000-8000-00805f9b34fb';

// Pares conhecidos de serviço → [notificação, escrita] dos adaptadores BLE mais vendidos
const BLE_PAIRS = {
  '0000ffe0': ['0000ffe1', '0000ffe1'], '0000fff0': ['0000fff1', '0000fff2'], '000018f0': ['00002af0', '00002af1'],
  'e7810a71': ['bef8d6c9', 'bef8d6c9']
};
// Traduz os erros do Web Bluetooth para o que o usuário pode fazer
function bleHint(e){
  const m = String(e?.message || e);
  if (e?.name === 'NotFoundError') return 'Nenhum adaptador escolhido. Se a lista veio vazia: ligue a Localização do celular e, em Configurações → Apps → Chrome → Permissões, permita “Dispositivos por perto” (Samsung: “Dispositivos próximos”). Se o adaptador for Bluetooth clássico, use “Bluetooth clássico ou USB”.';
  if (e?.name === 'SecurityError') return 'O navegador bloqueou o Bluetooth nesta página. Abra o link direto no Chrome (HTTPS).';
  if (/GATT|connect|Connection|network/i.test(m)) return 'O adaptador não aceitou a conexão (' + m + '). Ele só atende um aparelho por vez: feche Torque, Car Scanner ou o app em outro celular, desligue o Bluetooth do outro celular, tire e recoloque o adaptador na tomada e tente de novo.';
  return m;
}
async function connectBLE(){
  let device;
  try { device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES }); }
  catch (e) { throw new Error(bleHint(e)); }
  log('Dispositivo escolhido: ' + (device.name || '(sem nome)'));
  // Alguns Android (Samsung em especial) falham na 1ª tentativa de GATT logo após escolher o aparelho
  let server, services;
  for (let i = 1; ; i++){
    try {
      server = await device.gatt.connect();
      await sleep(i === 1 ? 300 : 800);   // tempo para o Android terminar a descoberta de serviços
      services = await server.getPrimaryServices();
      break;
    } catch (e) {
      log('⚠ Tentativa ' + i + ' de conexão BLE: ' + e.message);
      try { device.gatt.disconnect(); } catch {}
      if (e.name === 'NotFoundError'){ throw new Error('O dispositivo não expõe nenhum serviço serial conhecido (FFE0/FFF0/18F0). Pode ser Bluetooth clássico: tente “Bluetooth clássico ou USB”.'); }
      if (i >= 3) throw new Error(bleHint(e));
      await sleep(1000 * i);
    }
  }
  const gatt = []; let pick = null;
  for (const s of services){
    const chars = await s.getCharacteristics().catch(() => []);
    gatt.push({ servico: s.uuid, caracteristicas: chars.map(c => ({ uuid: c.uuid,
      props: ['read','write','writeWithoutResponse','notify','indicate'].filter(p => c.properties[p]).join(', ') })) });
    const known = BLE_PAIRS[s.uuid.slice(0, 8)];
    const byId = id => chars.find(c => c.uuid.startsWith(id));
    const canN = c => c && (c.properties.notify || c.properties.indicate), canW = c => c && (c.properties.write || c.properties.writeWithoutResponse);
    let n = known && byId(known[0]), w = known && byId(known[1]);
    if (!canN(n) || !canW(w)){
      // Desconhecido: prefere uma característica que notifica e escreve; senão, uma de cada
      const both = chars.find(c => canN(c) && canW(c));
      n = both || chars.find(canN); w = both || chars.find(c => canW(c) && c !== n) || chars.find(canW);
    }
    if (canN(n) && canW(w) && (!pick || (known && !pick.known))) pick = { n, w, s, known: !!known };
  }
  if (!pick){ device.gatt.disconnect(); throw new Error('Não encontrei uma característica de escrita e uma de notificação no mesmo serviço.'); }
  let cb = () => {};
  pick.n.addEventListener('characteristicvaluechanged', e => cb(dec.decode(e.target.value)));
  try { await pick.n.startNotifications(); }
  catch (e) { log('⚠ Notificações: ' + e.message + '. Tentando de novo.'); await sleep(500); await pick.n.startNotifications(); }
  device.addEventListener('gattserverdisconnected', onLost);
  let noResp = !!pick.w.properties.writeWithoutResponse;
  return {
    kind: 'BLE', name: device.name || '(sem nome)',
    meta: { 'ID no navegador': device.id, 'Serviço': pick.s.uuid, 'Característica de escrita': pick.w.uuid, 'Característica de notificação': pick.n.uuid },
    gatt,
    onData: f => cb = f,
    async send(str){
      const data = enc.encode(str);
      for (let i = 0; i < data.length; i += 20){
        const chunk = data.slice(i, i + 20);
        try {
          if (noResp) await pick.w.writeValueWithoutResponse(chunk); else await pick.w.writeValueWithResponse(chunk);
        } catch (e) {
          // Alguns clones anunciam os dois modos mas só aceitam um; troca e tenta de novo
          if (!pick.w.properties.write || !pick.w.properties.writeWithoutResponse) throw e;
          noResp = !noResp; log('⚠ Escrita BLE falhou (' + e.message + '). Trocando o modo de escrita.');
          if (noResp) await pick.w.writeValueWithoutResponse(chunk); else await pick.w.writeValueWithResponse(chunk);
        }
      }
    },
    close(){ device.removeEventListener('gattserverdisconnected', onLost); if (device.gatt.connected) device.gatt.disconnect(); }
  };
}

async function connectSerial(){
  const port = await navigator.serial.requestPort({ allowedBluetoothServiceClassIds: [SPP] });
  await port.open({ baudRate: 38400 });
  const info = port.getInfo();
  const writer = port.writable.getWriter();
  const reader = port.readable.getReader();
  let cb = () => {}, alive = true;
  (async () => {
    try { while (alive){ const { value, done } = await reader.read(); if (done) break; cb(dec.decode(value)); } }
    catch {}
    if (alive) onLost();
  })();
  const meta = {};
  if (info.bluetoothServiceClassId) meta['Serviço Bluetooth'] = info.bluetoothServiceClassId;
  if (info.usbVendorId) meta['USB VID:PID'] = info.usbVendorId.toString(16).padStart(4,'0') + ':' + (info.usbProductId||0).toString(16).padStart(4,'0');
  meta['Baud rate'] = '38400 (ignorado no Bluetooth)';
  return {
    kind: 'Serial', name: info.bluetoothServiceClassId ? 'Bluetooth SPP' : 'Porta serial',
    meta, gatt: null,
    onData: f => cb = f,
    send: str => writer.write(enc.encode(str)),
    async close(){ alive = false; try { await reader.cancel(); } catch {} reader.releaseLock(); writer.releaseLock(); await port.close(); }
  };
}

/* ============ Protocolo ELM327 ============ */
let link = null, buf = '', pending = null, abort = null, queue = Promise.resolve(), late = false;
// pids: null = a central do carro ainda não respondeu; Set = respondeu (vazio se ela não informa a lista)
const state = { proto: null, pids: null };

function onData(chunk){
  buf += chunk.replace(/\0/g, '');   // alguns clones mandam 0x00 no meio da resposta
  const i = buf.indexOf('>');
  if (i < 0 || !pending) return;
  const lines = buf.slice(0, i).split(/[\r\n]+/).map(s => s.trim()).filter(Boolean);
  buf = '';
  const p = pending; pending = null; p(lines);
}

// quiet: leituras contínuas do painel não vão para o log (seriam dezenas por segundo)
function rawCmd(c, timeout = 3000, quiet = false){
  return new Promise((resolve, reject) => {
    if (!link) return reject(new Error('Não conectado'));
    const loud = !quiet || logPoll, t0 = Date.now();
    const end = () => { clearTimeout(t); if (pending === mine) pending = null; if (abort === stop) abort = null; };
    const t = setTimeout(() => {
      end(); late = true;
      if (loud) log('← (sem resposta em ' + timeout / 1000 + ' s' + (buf.trim() ? '; chegou só: ' + buf.trim().replace(/[\r\n]+/g, ' | ') : '') + ')');
      reject(new Error('Sem resposta para ' + c));
    }, timeout);
    const mine = lines => {
      end();
      lines = lines.filter(l => l.replace(/\s/g, '').toUpperCase() !== c.replace(/\s/g, '').toUpperCase());
      // A demora entra no log: é ela que diz se o carro é lento ou se nem respondeu
      const s = (Date.now() - t0) / 1000;
      if (loud) log('← ' + (lines.join(' | ') || '(vazio)') + (s >= 1 ? '  (' + s.toFixed(1).replace('.', ',') + ' s)' : ''));
      resolve(lines);
    };
    const stop = () => { end(); reject(new Error('Não conectado')); };
    pending = mine; abort = stop;
    buf = '';
    if (loud) log('→ ' + c);
    link.send(c + '\r').catch(e => { end(); reject(e); });
  });
}
// Depois de um comando sem resposta o ELM pode continuar ocupado (procurando o protocolo, por exemplo).
// Mandar outro agora interrompe o atual ("STOPPED") e a resposta atrasada seria lida como a do próximo,
// deixando todas as respostas trocadas dali em diante. Então espera o '>' que falta (até 5 s).
function settle(){
  late = false;
  if (buf.includes('>')){ buf = ''; return; }
  return new Promise(res => {
    const mine = () => { clearTimeout(t); if (pending === mine){ pending = null; buf = ''; } if (abort === mine) abort = null; res(); };
    const t = setTimeout(mine, 5000);
    pending = abort = mine;
  });
}
// Serializa comandos: o ELM só processa um por vez
function cmd(c, timeout, quiet){
  // Se a conexão cair e voltar, um comando que ficou na fila da antiga não pode ir para a nova
  const l = link, same = () => { if (link !== l) throw new Error('Não conectado'); };
  const p = queue.then(() => { same(); return late && link ? settle() : null; }).then(() => { same(); return rawCmd(c, timeout, quiet); });
  queue = p.catch(() => {}); return p;
}

// Avisos do ELM enquanto abre a comunicação. Alguns clones colam a resposta na mesma linha
// ("SEARCHING...4100BE3EB811"), então sai só o aviso, não a linha inteira.
const NOISE = /^(?:(?:SEARCHING|BUS ?INIT)[:.\s]*(?:OK(?![A-Z]))?[:.\s]*)+/i;
const ERR = /NO DATA|UNABLE TO CONNECT|CAN ERROR|BUS ERROR|BUS BUSY|FB ERROR|DATA ERROR|STOPPED|ERROR|^\?$/i;
const clean = lines => lines.map(l => l.replace(NOISE, '')).filter(Boolean);
const first = lines => clean(lines).filter(l => l !== 'OK')[0] || '—';
// Linhas de dados em hex; remove o índice "0:" de respostas CAN com vários quadros
const hexLines = lines => clean(lines).map(l => l.replace(/\s/g, '').toUpperCase().replace(/^[0-9A-F]:/, ''))
  .filter(l => /^[0-9A-F]+$/.test(l) && l.length % 2 === 0);
const bytesOf = h => (h.match(/../g) || []).map(x => parseInt(x, 16));

const pidRows = (lines, p) => hexLines(lines).filter(h => h.startsWith('41' + p)).map(h => bytesOf(h.slice(4)));
async function pidAll(p, timeout = 4000, quiet){ return pidRows(await cmd('01' + p, timeout, quiet), p); }
async function pid(p, timeout, quiet){ return (await pidAll(p, timeout, quiet))[0] || null; }

async function initELM(){
  try { await cmd('ATZ', 5000); } catch (e) { log('⚠ ATZ sem resposta, seguindo mesmo assim'); }
  for (const c of ['ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATSP0']) await cmd(c);
  const id = clean(await cmd('ATI')).find(l => /ELM|STN|OBD/i.test(l)) || '?';
  ficha.adaptador['Versão (ATI)'] = id;
  setStatus('on', link.name + ' · ' + id);
}

/* ============ UI geral ============ */
const logLines = []; let logPoll = false, logDirty = false;
function log(s){
  logLines.push(new Date().toLocaleTimeString() + '  ' + s);
  if (logLines.length > 3000) logLines.splice(0, 1000);
  // Agrupa as escritas no DOM: com leitura rápida chegam dezenas de linhas por segundo
  if (!logDirty){ logDirty = true; requestAnimationFrame(() => {
    logDirty = false; const el = $('logOut');
    el.textContent = logLines.slice(-600).join('\n') + '\n'; el.scrollTop = el.scrollHeight;
  }); }
}
function setStatus(kind, txt){ $('dot').className = 'dot ' + kind; $('statusTxt').textContent = txt; }
function setConnected(on){
  document.querySelectorAll('[data-conn]').forEach(b => b.disabled = !on);
  document.body.classList.toggle('linked', on);   // desconectado, só o botão principal de cada tela aparece
  $('btnConn').textContent = on ? 'Desconectar' : 'Conectar';
  $('btnConn').classList.toggle('primary', !on);
  $('btnBle').disabled = !env.ble; $('btnSerial').disabled = !env.serial;
  $('intro').hidden = on;
}
function download(name, text, type = 'text/plain'){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Navegação: uma tela por vez, com o nome no endereço (#falhas) para o botão Voltar do celular funcionar
const TOP = ['painel', 'viagens', 'falhas', 'ferramentas', 'ajustes'];
function showTab(id){
  if (!$(id)?.classList.contains('tab')) id = 'painel';
  document.querySelectorAll('section.tab').forEach(s => s.classList.toggle('on', s.id === id));
  const top = TOP.includes(id) ? id : $(id).dataset.parent;
  document.querySelectorAll('.bnav [data-go]').forEach(b => b.setAttribute('aria-current', b.dataset.go === top ? 'page' : 'false'));
  scrollTo(0, 0);
  if (id === 'tensao') draw();
  dispatchEvent(new CustomEvent('tab', { detail: id }));
}
function go(id){ if (location.hash.slice(1) === id) showTab(id); else location.hash = id; }
addEventListener('hashchange', () => showTab(location.hash.slice(1)));
const tabOpen = id => $(id).classList.contains('on');

async function connect(fn){
  try {
    setStatus('busy', 'Conectando…');
    link = await fn(); link.onData(onData);
    state.pids = state.proto = null;   // pode ser outro carro, e o ATSP0 abaixo faz o ELM procurar de novo
    ficha.conexao = { 'Transporte': link.kind, 'Nome': link.name, ...link.meta };
    ficha.gatt = link.gatt;
    log('Conectado: ' + link.kind + ' · ' + link.name);
    setConnected(true);
    await initELM();
    renderFicha();
    await doRead();
    dispatchEvent(new Event('connected'));
  } catch (e) {
    log('⚠ ' + e.message);
    if (!link) setStatus('', 'Desconectado');
    $('verdict').className = 'verdict bad'; $('verdict').textContent = e.message;
  }
}

async function disconnect(lost){
  stopLoops();
  const l = link; link = null;
  try { await l?.close(); } catch {}
  abort?.();   // o comando que estava esperando não pode vencer o prazo no meio da próxima conexão
  pending = null; buf = ''; queue = Promise.resolve(); late = false;
  setConnected(false); setStatus('', 'Desconectado'); log('Desconectado');
  // lost: a conexão caiu sozinha (carro desligado, adaptador fora de alcance), não foi o botão
  dispatchEvent(new CustomEvent('disconnected', { detail: { lost: lost === true } }));
}
function onLost(){ if (!link) return; log('⚠ Conexão perdida'); disconnect(true); }
function stopLoops(){
  voltOn = false; $('btnLoop').textContent = 'Monitorar (1 s)';
  liveOn = false; $('btnLive').textContent = 'Iniciar leitura'; $('liveMode').disabled = false;
  rec = false; $('btnRec').textContent = 'Gravar CSV';
}

/* ============ Tensão ============ */
const samples = [], sampleTimes = []; let voltOn = false;

function classify(v){
  if (v < 11.8) return ['bad', 'Bateria descarregada ou leitura com falha'];
  if (v < 12.4) return ['warn', 'Motor desligado · bateria fraca'];
  if (v < 13.0) return ['ok', 'Motor desligado · bateria OK'];
  if (v < 13.5) return ['warn', 'Carga baixa ou bateria recém-carregada'];
  if (v <= 14.8) return ['ok', 'Motor ligado · alternador carregando OK'];
  return ['bad', 'Sobrecarga · verificar o regulador'];
}
async function readVoltage(){
  const line = clean(await cmd('ATRV')).find(l => /^\d+([.,]\d+)?\s*V?$/i.test(l));
  const v = line ? parseFloat(line.replace(',', '.')) : NaN;
  if (isNaN(v)) throw new Error('Resposta inesperada ao ATRV');
  return v;
}
function show(v){
  samples.push(v); sampleTimes.push(new Date().toLocaleTimeString());
  if (samples.length > 120){ samples.shift(); sampleTimes.shift(); }
  $('v').textContent = v.toFixed(1);
  const [cls, txt] = classify(v); $('verdict').className = 'verdict ' + cls; $('verdict').textContent = txt;
  const min = Math.min(...samples), max = Math.max(...samples), avg = samples.reduce((a, b) => a + b, 0) / samples.length;
  $('min').textContent = min.toFixed(2); $('max').textContent = max.toFixed(2); $('avg').textContent = avg.toFixed(2);
  draw();
}
function draw(){
  const c = $('chart'); if (!c.clientWidth) return;
  const dpr = devicePixelRatio || 1;
  c.width = c.clientWidth * dpr; c.height = c.clientHeight * dpr;
  const g = c.getContext('2d'), W = c.width, H = c.height, lo = 10, hi = 16;
  const y = v => H - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * H;
  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(76,195,138,.12)'; g.fillRect(0, y(14.8), W, y(13.5) - y(14.8));
  g.fillStyle = 'rgba(76,195,138,.06)'; g.fillRect(0, y(12.9), W, y(12.4) - y(12.9));
  if (samples.length < 2) return;
  g.strokeStyle = '#ffb000'; g.lineWidth = 2 * dpr; g.beginPath();
  samples.forEach((v, i) => { const x = i / (samples.length - 1) * W; i ? g.lineTo(x, y(v)) : g.moveTo(x, y(v)); });
  g.stroke();
}
async function doRead(){ try { show(await readVoltage()); } catch (e) { log('⚠ ' + e.message); } }
async function voltLoop(){ while (voltOn && link){ await doRead(); await sleep(1000); } }

$('btnRead').onclick = doRead;
$('btnLoop').onclick = () => {
  voltOn = !voltOn;
  $('btnLoop').textContent = voltOn ? 'Parar monitoramento' : 'Monitorar (1 s)';
  if (voltOn) voltLoop();
};
$('btnCal').onclick = async () => {
  const v = parseFloat($('calVal').value);
  if (!(v >= 5 && v <= 20)) { alert('Digite a tensão medida, entre 5 e 20 V (ex.: 12.62).'); return; }
  const r = first(await cmd('ATCV ' + String(Math.round(v * 100)).padStart(4, '0')).catch(e => [e.message]));
  alert(r === '?' ? 'Este adaptador não aceita ATCV (comum em clones).' : 'Resposta: ' + r);
  doRead();
};
$('btnCalReset').onclick = async () => { await cmd('ATCV 0000').catch(() => {}); doRead(); };

/* ============ Ficha ============ */
const ficha = { conexao: {}, adaptador: {}, veiculo: {}, monitores: {}, gatt: null };

const OBD_STD = {1:'OBD-II (CARB, EUA)',2:'OBD (EPA, EUA)',3:'OBD e OBD-II',4:'OBD-I',5:'Não é compatível com OBD',
  6:'EOBD (Europa)',7:'EOBD e OBD-II',8:'EOBD e OBD',9:'EOBD, OBD e OBD-II',10:'JOBD (Japão)',11:'JOBD e OBD-II',12:'JOBD e EOBD',13:'JOBD, EOBD e OBD-II',
  17:'EMD (diagnóstico do fabricante)',21:'WWH-OBD',28:'OBDBr-1 (Brasil, fase 1)',29:'OBDBr-2 (Brasil, fase 2)',30:'KOBD (Coreia)',31:'IOBD I (Índia)',32:'IOBD II (Índia)'};
const PROTO = {1:'SAE J1850 PWM',2:'SAE J1850 VPW',3:'ISO 9141-2',4:'ISO 14230-4 KWP (5 baud)',5:'ISO 14230-4 KWP (rápido)',
  6:'ISO 15765-4 CAN 11 bit 500k',7:'ISO 15765-4 CAN 29 bit 500k',8:'ISO 15765-4 CAN 11 bit 250k',9:'ISO 15765-4 CAN 29 bit 250k',A:'SAE J1939'};
const FUEL_SYS = {1:'Malha aberta (motor frio)',2:'Malha fechada (sonda ativa)',4:'Malha aberta (carga ou desaceleração)',8:'Malha aberta (falha)',16:'Malha fechada com falha na sonda'};
const FUEL_TYPE = {1:'Gasolina',2:'Metanol',3:'Etanol',4:'Diesel',5:'GLP',6:'GNV',8:'Elétrico',9:'Bicombustível (gasolina)',11:'Bicombustível (etanol)',16:'Híbrido gasolina',17:'Híbrido etanol',18:'Híbrido diesel',19:'Híbrido elétrico'};

/* Decodificação SAE J1979, modo 01. b = bytes A, B, C, D da resposta. */
const w16 = b => b[0] * 256 + b[1];
const s16 = b => { const v = w16(b); return v > 32767 ? v - 65536 : v; };
const pct = b => Math.round(b[0] * 100 / 255);
const trim = b => ((b[0] - 128) * 100 / 128).toFixed(1);
const lambda = b => (w16(b) * 2 / 65536).toFixed(3);
const temp = b => b[0] - 40;
const PIDS = {
  0x01:{ name:'Status do monitor / luz de injeção' },
  0x03:{ name:'Sistema de combustível', t:b => FUEL_SYS[b[0]] || 'código ' + b[0] },
  0x04:{ name:'Carga do motor', unit:'%', f:pct, ref:'15–35' },
  0x05:{ name:'Temperatura do motor', unit:'°C', f:temp, ref:'85–105' },
  0x06:{ name:'Ajuste curto B1', unit:'%', f:trim, ref:'−10 a +10' },
  0x07:{ name:'Ajuste longo B1', unit:'%', f:trim, ref:'−10 a +10' },
  0x08:{ name:'Ajuste curto B2', unit:'%', f:trim },
  0x09:{ name:'Ajuste longo B2', unit:'%', f:trim },
  0x0A:{ name:'Pressão de combustível', unit:'kPa', f:b => b[0] * 3 },
  0x0B:{ name:'Pressão do coletor (MAP)', unit:'kPa', f:b => b[0], ref:'25–45' },
  0x0C:{ name:'RPM', unit:'rpm', n:2, f:b => Math.round(w16(b) / 4), ref:'750–950' },
  0x0D:{ name:'Velocidade', unit:'km/h', f:b => b[0] },
  0x0E:{ name:'Avanço de ignição', unit:'°', f:b => (b[0] / 2 - 64).toFixed(1), ref:'5–20' },
  0x0F:{ name:'Temp. ar de admissão', unit:'°C', f:temp },
  0x10:{ name:'Fluxo de ar (MAF)', unit:'g/s', n:2, f:b => (w16(b) / 100).toFixed(2) },
  0x11:{ name:'Posição da borboleta', unit:'%', f:pct },
  0x13:{ name:'Sondas O2 instaladas', t:b => { const s = []; for (let i = 0; i < 8; i++) if (b[0] & (1 << i)) s.push('B' + (i < 4 ? 1 : 2) + 'S' + (i % 4 + 1)); return s.join(', ') || 'nenhuma'; } },
  0x1C:{ name:'Padrão OBD', t:b => OBD_STD[b[0]] || 'código ' + b[0] },
  0x1F:{ name:'Tempo desde a partida', unit:'s', n:2, f:w16 },
  0x21:{ name:'Distância com luz acesa', unit:'km', n:2, f:w16 },
  0x22:{ name:'Pressão do rail (rel. vácuo)', unit:'kPa', n:2, f:b => (w16(b) * 0.079).toFixed(1) },
  0x23:{ name:'Pressão do rail', unit:'kPa', n:2, f:b => w16(b) * 10 },
  0x2C:{ name:'EGR comandada', unit:'%', f:pct },
  0x2D:{ name:'Erro da EGR', unit:'%', f:trim },
  0x2E:{ name:'Purga do cânister', unit:'%', f:pct },
  0x2F:{ name:'Nível de combustível', unit:'%', f:pct },
  0x30:{ name:'Aquecimentos desde a limpeza', unit:'', f:b => b[0] },
  0x31:{ name:'Distância desde a limpeza', unit:'km', n:2, f:w16 },
  0x32:{ name:'Pressão do EVAP', unit:'Pa', n:2, f:b => (s16(b) / 4).toFixed(0) },
  0x33:{ name:'Pressão barométrica', unit:'kPa', f:b => b[0] },
  0x3C:{ name:'Temp. catalisador B1S1', unit:'°C', n:2, f:b => Math.round(w16(b) / 10 - 40) },
  0x3D:{ name:'Temp. catalisador B2S1', unit:'°C', n:2, f:b => Math.round(w16(b) / 10 - 40) },
  0x3E:{ name:'Temp. catalisador B1S2', unit:'°C', n:2, f:b => Math.round(w16(b) / 10 - 40) },
  0x3F:{ name:'Temp. catalisador B2S2', unit:'°C', n:2, f:b => Math.round(w16(b) / 10 - 40) },
  0x42:{ name:'Tensão da ECU', unit:'V', n:2, f:b => (w16(b) / 1000).toFixed(2), ref:'13,5–14,8' },
  0x43:{ name:'Carga absoluta', unit:'%', n:2, f:b => Math.round(w16(b) * 100 / 255) },
  0x44:{ name:'Lambda comandado', unit:'λ', n:2, f:lambda },
  0x45:{ name:'Borboleta relativa', unit:'%', f:pct },
  0x46:{ name:'Temperatura ambiente', unit:'°C', f:temp },
  0x47:{ name:'Borboleta absoluta B', unit:'%', f:pct },
  0x48:{ name:'Borboleta absoluta C', unit:'%', f:pct },
  0x49:{ name:'Pedal do acelerador D', unit:'%', f:pct },
  0x4A:{ name:'Pedal do acelerador E', unit:'%', f:pct },
  0x4B:{ name:'Pedal do acelerador F', unit:'%', f:pct },
  0x4C:{ name:'Borboleta comandada', unit:'%', f:pct },
  0x4D:{ name:'Tempo com luz acesa', unit:'min', n:2, f:w16 },
  0x4E:{ name:'Tempo desde a limpeza', unit:'min', n:2, f:w16 },
  0x51:{ name:'Tipo de combustível', t:b => FUEL_TYPE[b[0]] || 'código ' + b[0] },
  0x52:{ name:'Etanol no tanque', unit:'%', f:pct },
  0x53:{ name:'Pressão absoluta do EVAP', unit:'kPa', n:2, f:b => (w16(b) / 200).toFixed(2) },
  0x54:{ name:'Pressão do EVAP (ampla)', unit:'Pa', n:2, f:s16 },
  0x55:{ name:'Ajuste curto sonda 2 · B1', unit:'%', f:trim },
  0x56:{ name:'Ajuste longo sonda 2 · B1', unit:'%', f:trim },
  0x57:{ name:'Ajuste curto sonda 2 · B2', unit:'%', f:trim },
  0x58:{ name:'Ajuste longo sonda 2 · B2', unit:'%', f:trim },
  0x59:{ name:'Pressão absoluta do rail', unit:'kPa', n:2, f:b => w16(b) * 10 },
  0x5A:{ name:'Pedal relativo', unit:'%', f:pct },
  0x5B:{ name:'Bateria híbrida', unit:'%', f:pct },
  0x5C:{ name:'Temperatura do óleo', unit:'°C', f:temp },
  0x5D:{ name:'Ponto de injeção', unit:'°', n:2, f:b => (w16(b) / 128 - 210).toFixed(1) },
  0x5E:{ name:'Consumo', unit:'L/h', n:2, f:b => (w16(b) / 20).toFixed(1) },
  0xA6:{ name:'Hodômetro', unit:'km', n:4, f:b => ((b[0] * 16777216 + b[1] * 65536 + b[2] * 256 + b[3]) / 10).toFixed(1) },
};
['B1S1','B1S2','B1S3','B1S4','B2S1','B2S2','B2S3','B2S4'].forEach((s, i) => {
  PIDS[0x14 + i] = { name:'Sonda O2 ' + s, unit:'V', f:b => (b[0] / 200).toFixed(3), ref: i === 0 ? 'oscila 0,1–0,9' : i === 1 ? '0,5–0,8 estável' : undefined };
  PIDS[0x24 + i] = { name:'Sonda larga ' + s, unit:'λ', n:2, f:lambda };
  PIDS[0x34 + i] = { name:'Sonda larga ' + s + ' (corrente)', unit:'λ', n:2, f:lambda };
});
function fmtPid(p, b){
  const d = PIDS[p];
  if (!d || !b || b.length < (d.n || 1)) return null;
  return d.t ? d.t(b) : d.f ? d.f(b) : null;
}

// Silêncio que a linha K exige antes de abrir a comunicação de novo: a central só encerra a sessão
// anterior depois de 5 s sem ouvir nada (P3 máximo, ISO 14230). Insistir antes dá "BUS INIT: ERROR".
const KLINE_IDLE = 5500;
// Espera sem falar com o carro. A tensão é medida pelo próprio adaptador, então dá para continuar lendo
async function quietWait(ms){
  const end = Date.now() + ms, l = link;
  while (link === l && Date.now() < end){ await readAtrv(); await sleep(Math.min(1000, Math.max(0, end - Date.now()))); }
  return link === l;
}
// Tenta o automático; se o clone não achar, testa protocolo por protocolo
async function detectProtocol(info = () => {}){
  const number = async () => first(await cmd('ATDPN')).replace(/^A/i, '');
  let opened = null;   // protocolo em que a central aceitou a comunicação, mesmo sem responder ao pedido
  const attempt = async (p, t) => {
    await cmd('ATSP' + p);
    for (let i = 0; i < 4; i++){
      // 0100 três vezes; por último o giro (010C), para o carro que não informa a lista de PIDs
      const q = i < 3 ? '00' : '0C', r = await cmd('01' + q, t).catch(() => null);
      if (!r) return false;
      if (pidRows(r, q).length){ state.proto = await number(); return true; }
      // NO DATA = o protocolo está certo, a central é que não respondeu a tempo. Trocar de protocolo aqui
      // derruba a comunicação que acabou de abrir: pergunta de novo, dando mais tempo (ATST FF, cerca de 1 s).
      if (!r.some(x => /NO DATA/i.test(x))) return false;
      if (!i){
        opened ||= p === '0' ? await number() : p;
        info('O carro aceitou a conexão. Esperando a resposta…');
        await cmd('ATSTFF').catch(() => {});
      }
      await sleep(250);
    }
    return false;
  };
  info('Procurando a central do carro…');
  if (await attempt('0', 15000)) return true;
  const order = ['6', '5', '4', '3', '7', '8', '9'].sort((a, b) => (b === opened) - (a === opened));
  for (const p of order){
    info('Procurando a central do carro (protocolo ' + p + ')…');
    if (/[345]/.test(p) && !(await quietWait(KLINE_IDLE))) return false;
    if (await attempt(p, 8000)) return true;
  }
  await cmd('ATSP0');
  return false;
}

// null = o carro não respondeu
async function supportedPids(info){
  if (!(await detectProtocol(info))) return null;
  const set = new Set();
  for (let base = 0; base <= 0xA0; base += 0x20){
    // Só pergunta o que a faixa anterior disse que existe, então vale insistir se uma resposta se perder
    let all = [];
    for (let i = 0; i < 3 && !all.length; i++) all = await pidAll(hex2(base), 4000).catch(() => []);
    if (!all.length) break;
    for (const b of all) for (let i = 0; i < 32; i++) if (b[i >> 3] & (0x80 >> (i & 7))) set.add(base + i + 1);
    if (!set.has(base + 0x20)) break;
  }
  return set;
}
// Uma detecção por vez: quem pede no meio espera a que já está rodando. Duas ao mesmo tempo
// misturam ATSP0 e 0100 na fila, o ELM volta a procurar o protocolo e os pedidos estouram o tempo.
// Uma falha não fica guardada: quem precisar (o motor de leitura) tenta de novo.
let pidsJob = null, pidsLink = null;
async function loadPids(info, force){
  while (pidsJob && (force || pidsLink !== link)) await pidsJob.catch(() => {});
  if (pidsJob) return pidsJob;
  if (state.pids && !force) return state.pids;
  const l = pidsLink = link;
  pidsJob = supportedPids(info).then(s => { if (link === l) state.pids = s; return s; });
  let found;
  try { found = await pidsJob; } finally { pidsJob = null; }
  if (found && link === l) dispatchEvent(new Event('carfound'));
  return found;
}

function readiness(b){
  const [, B, C, D] = b, rows = [];
  const add = (name, avail, incomplete) => { if (avail) rows.push([name, incomplete ? 'incompleto' : 'pronto']); };
  add('Falha de combustão', B & 1, B & 0x10);
  add('Sistema de combustível', B & 2, B & 0x20);
  add('Componentes', B & 4, B & 0x40);
  if (!(B & 0x08)){
    ['Catalisador','Catalisador aquecido','Sistema evaporativo (EVAP)','Ar secundário','Ar-condicionado','Sonda lambda','Aquecimento da sonda','EGR']
      .forEach((n, i) => add(n, C & (1 << i), D & (1 << i)));
  }
  return rows;
}

function ascii09(lines, mid){
  const out = [];
  for (let h of hexLines(lines)){
    if (h.startsWith('49' + mid)) h = h.slice(6);
    for (const x of bytesOf(h)) if (x >= 0x20 && x < 0x7F) out.push(String.fromCharCode(x));
  }
  return out.join('').trim() || null;
}

function decodeVIN(lines){
  const b = bytesOf(hexLines(lines).join(''));
  const out = [];
  for (let k = 0; k < b.length; k++){
    // 0x49 ('I') nunca aparece num VIN, então marca o início de "49 02 nn"
    if (b[k] === 0x49 && b[k + 1] === 0x02){ k += 2; continue; }
    const ch = String.fromCharCode(b[k]);
    if (/[A-HJ-NPR-Z0-9]/.test(ch)) out.push(ch);
  }
  return out.length >= 17 ? out.slice(-17).join('') : null;
}

async function gerarFicha(){
  const btn = $('btnFicha'); btn.disabled = true;
  const A = ficha.adaptador, V = ficha.veiculo;
  const step = async (label, fn) => {
    $('fichaStep').textContent = label + '…';
    try { await fn(); } catch (e) { log('⚠ ' + label + ': ' + e.message); }
    renderFicha();
  };
  await step('Versão', async () => { A['Versão (ATI)'] = first(await cmd('ATI')); });
  await step('Descrição', async () => { A['Descrição (AT@1)'] = first(await cmd('AT@1')); });
  await step('Identificador', async () => { const r = first(await cmd('AT@2')); A['Identificador (AT@2)'] = r === '?' ? 'não suportado' : r; });
  await step('Chip STN', async () => { const r = first(await cmd('STI')); A['Chip STN (STI)'] = r === '?' ? 'não (ELM327 ou clone)' : r; });
  await step('Tensão', async () => { A['Tensão no pino 16 (ATRV)'] = first(await cmd('ATRV')); });
  let pbOk = null;
  await step('Teste de firmware', async () => { pbOk = first(await cmd('ATPB C0 01')) === 'OK'; });
  {
    const ver = (A['Versão (ATI)'] || '').match(/v(\d+\.\d+)/i)?.[1];
    let verdict = 'Indeterminado';
    if (ver === '1.5') verdict = 'Provável clone: a Elm Electronics nunca lançou a versão 1.5';
    else if (pbOk === false && ver && parseFloat(ver) >= 1.4) verdict = 'Provável clone: diz ser v' + ver + ', mas recusa ATPB (comando da v1.4)';
    else if (pbOk) verdict = 'Aceita os comandos da v1.4 · firmware coerente com a versão';
    A['Original ou clone?'] = verdict;
  }
  await step('Detectando protocolo do carro (pode levar até 1 min)', async () => {
    await loadPids(s => $('fichaStep').textContent = s, true);
    state.proto = first(await cmd('ATDPN')).replace(/^A/i, '');
    const dp = first(await cmd('ATDP')).replace(/^AUTO,?\s*/i, '');
    V['Protocolo'] = dp && dp !== '—' ? dp : PROTO[state.proto] || '?';
    V['Protocolo (nº ELM)'] = state.proto;
    V['PIDs suportados'] = state.pids?.size ? state.pids.size + ' (lista abaixo)' : state.pids ? 'o carro não informa a lista' : 'o carro não respondeu: chave em ON?';
  });
  if (state.pids?.size){
    await step('Luz de injeção', async () => {
      const b = await pid('01'); if (!b) return;
      V['Luz de injeção (MIL)'] = (b[0] & 0x80) ? 'ACESA' : 'apagada';
      V['Códigos armazenados'] = b[0] & 0x7F;
      diag.luzInjecao = V['Luz de injeção (MIL)']; diag.qtdCodigos = b[0] & 0x7F;
      if (b.length >= 4) ficha.monitores = Object.fromEntries(readiness(b));
    });
    for (const [p, label] of [[0x1C, 'Padrão OBD'], [0x51, 'Combustível'], [0x03, 'Sistema de combustível'], [0x13, 'Sondas O2 instaladas']])
      if (state.pids.has(p)) await step(label, async () => { const v = fmtPid(p, await pid(hex2(p))); if (v != null) V[label] = v; });
    await step('Calibração da ECU', async () => { const s = ascii09(await cmd('0904', 8000), '04'); if (s) V['Calibração (0904)'] = s; });
    await step('Nome da ECU', async () => { const s = ascii09(await cmd('090A', 8000), '0A'); if (s) V['Nome da ECU (090A)'] = s; });
    await step('Chassi (VIN)', async () => { const r = await cmd('0902', 8000); V['Chassi (VIN)'] = decodeVIN(r) || 'não informado pelo carro'; });
  }
  $('fichaStep').textContent = 'Ficha pronta · ' + new Date().toLocaleString();
  btn.disabled = !link;
}

function renderFicha(){
  const sec = (t, o) => o && Object.keys(o).length
    ? '<h3>' + t + '</h3><dl class="kv">' + Object.entries(o).map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>' : '';
  let html = sec('Conexão', ficha.conexao) + sec('Adaptador', ficha.adaptador) + sec('Veículo', ficha.veiculo) + sec('Monitores de prontidão', ficha.monitores);
  if (state.pids?.size){
    html += '<h3>PIDs suportados pelo carro</h3><div class="tw"><table>' +
      [...state.pids].filter(p => p % 0x20).sort((a, b) => a - b)
        .map(p => '<tr><td><code>01' + hex2(p) + '</code></td><td>' + esc(PIDS[p]?.name || '—') + '</td></tr>').join('') + '</table></div>';
  }
  if (ficha.gatt?.length){
    html += '<h3>Serviços Bluetooth (GATT)</h3><pre>' + esc(ficha.gatt.map(s =>
      s.servico + '\n' + s.caracteristicas.map(c => '  └ ' + c.uuid + '  [' + c.props + ']').join('\n')).join('\n\n')) + '</pre>';
  }
  $('fichaOut').innerHTML = html || '<div class="empty">Chave ligada, conecte e gere a ficha.</div>';
}
$('btnFicha').onclick = gerarFicha;

/* ============ Ao vivo ============ */
// A leitura em si fica no motor (engine.js); esta aba só registra o que quer ler e desenha os blocos.
const MAIN = [0x0C, 0x0D, 0x05, 0x04, 0x0B, 0x0E, 0x11, 0x0F, 0x06, 0x07, 0x14, 0x15, 0x03, 0x42, 0x2F, 0x52];
function liveList(){
  const known = state.pids?.size ? state.pids : null;
  const base = $('liveMode').value === 'all' && known ? [...known] : MAIN;
  return base.filter(p => p !== 0x01 && PIDS[p] && (PIDS[p].f || PIDS[p].t) && (!known || known.has(p))).sort((a, b) => a - b);
}
function buildTiles(list){
  $('tiles').innerHTML = list.map(p => { const d = PIDS[p];
    return '<div class="tile" id="t' + hex2(p) + '"><button class="tinfo" data-info="' + hex2(p) + '" aria-label="O que é ' + esc(d.name) + '?">i</button><span>' + esc(d.name) + '</span><b>--</b><span>' + (d.unit || '') + '</span>' +
      (d.ref ? '<small>ref.: ' + d.ref + '</small>' : '') +
      (d.f ? '<button class="tadd" data-add="' + hex2(p) + '" aria-label="Adicionar ' + esc(d.name) + ' ao painel" title="Adicionar ao painel">＋</button>' : '') + '</div>'; }).join('');
}
function setTile(p, val, na){
  const t = $('t' + hex2(p)); if (!t) return;
  t.classList.toggle('na', !!na);
  t.classList.toggle('txt', !na && PIDS[p].t != null);
  t.querySelector('b').textContent = val;
}
$('tiles').onclick = e => {
  const inf = e.target.closest('[data-info]'); if (inf){ openInfo('p' + inf.dataset.info); return; }
  const b = e.target.closest('[data-add]'); if (!b) return;
  dashAddSensor('p' + b.dataset.add);
  b.textContent = '✓'; setTimeout(() => b.textContent = '＋', 1200);
};

let liveOn = false, rec = false, lastAt = null, cycleSum = 0, cycleN = 0;
const lastVals = {};
const csv = { cols: [], rows: [] };
function csvLabel(){ $('btnCsv').textContent = 'Baixar CSV (' + csv.rows.length + ' linhas)'; $('btnCsv').disabled = !csv.rows.length; }

async function liveStart(){
  const info = s => $('liveInfo').textContent = s;
  $('liveMode').disabled = true;
  if (!state.pids) await loadPids(info).catch(() => null);
  if (!liveOn) return;
  const list = liveList();
  if (list.join() !== csv.cols.join()){ csv.cols = list; csv.rows = []; csvLabel(); }
  buildTiles(list);
  list.forEach(p => { const s = store.get('p' + hex2(p)); if (s) setTile(p, s.v ?? 'n/s', s.v == null); });
  info(state.pids ? list.length + ' sensores' : 'O carro ainda não respondeu. O app continua tentando.');
  need('sensores', list.map(p => 'p' + hex2(p)));
}
engineOn('value', (k, v) => {
  if (k[0] !== 'p' || k.length !== 3) return;
  const p = parseInt(k.slice(1), 16);
  lastVals[p] = v;
  if (liveOn) setTile(p, v ?? 'n/s', v == null);
});
engineOn('cycle', s => {
  if (!liveOn) return;
  lastAt = new Date().toLocaleTimeString(); cycleSum += s.seconds; cycleN++;
  if (rec){ csv.rows.push([lastAt, ...csv.cols.map(p => lastVals[p] ?? '')]); csvLabel(); }
  $('liveInfo').textContent = csv.cols.length + ' sensores · ciclo de ' + s.seconds.toFixed(1) + ' s · ' + s.rate.toFixed(1) + ' leituras/s' + (rec ? ' · gravando' : '');
});
$('btnLive').onclick = () => {
  liveOn = !liveOn;
  $('btnLive').textContent = liveOn ? 'Parar leitura' : 'Iniciar leitura';
  if (liveOn) liveStart(); else { release('sensores'); $('liveMode').disabled = false; }
};
$('btnRec').onclick = () => {
  rec = !rec;
  $('btnRec').textContent = rec ? 'Parar gravação' : 'Gravar CSV';
  if (rec && !liveOn) $('btnLive').click();
};
$('btnCsv').onclick = () => {
  // ; e vírgula decimal para abrir direto no Excel em português
  const head = ['Hora', ...csv.cols.map(p => PIDS[p].name + (PIDS[p].unit ? ' (' + PIDS[p].unit + ')' : ''))];
  const q = v => /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  const body = csv.rows.map(r => r.map(v => q(String(v).replace(/^(-?\d+)\.(\d+)$/, '$1,$2'))).join(';'));
  download('sensores-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.csv', '﻿' + [head.map(q).join(';'), ...body].join('\n'), 'text/csv');
};

/* ============ Falhas (DTC) ============ */
const diag = { luzInjecao: null, qtdCodigos: null, armazenados: null, pendentes: null, permanentes: null, monitores: null, congelamento: null };
// 03 armazenados, 07 pendentes, 0A permanentes (a central só apaga sozinha, depois de confirmar o conserto)
const DTC_KEY = { '03': 'armazenados', '07': 'pendentes', '0A': 'permanentes' };
function decodeDTC(hi, lo){
  const n = (hi << 8) | lo; if (!n) return null;
  return 'PCBU'[n >> 14] + ((n >> 12) & 3) + (n & 0xFFF).toString(16).toUpperCase().padStart(3, '0');
}
function dtcInfo(code){
  const sys = { P:'Motor e câmbio', C:'Chassi', B:'Carroceria', U:'Rede de comunicação' }[code[0]];
  const kind = code[1] === '0' ? 'genérico' : code[1] === '1' ? 'da montadora' : 'misto';
  const sub = code[0] === 'P' && '01'.includes(code[1]) ? ({1:'ar/combustível',2:'ar/combustível (injetores)',3:'ignição / falha de combustão',4:'emissões',5:'velocidade / marcha lenta',6:'ECU / saídas',7:'câmbio',8:'câmbio',9:'câmbio'})[code[2]] : '';
  return [sys, kind, sub].filter(Boolean).join(' · ');
}
// Lê os códigos (03, 07 ou 0A) sem mexer na tela
async function fetchDTC(mode){
  const resp = (parseInt(mode, 16) + 0x40).toString(16).toUpperCase();
  await ensurePids();
  const r = await cmd(mode, 10000);
  // NO DATA é como algumas centrais dizem "nenhum código"; os outros erros são o carro sem responder
  if (!hexLines(r).some(h => h.startsWith(resp)) && clean(r).some(l => ERR.test(l) && !/NO DATA/i.test(l)))
    throw new Error('O carro não respondeu ao pedido de códigos (' + first(r) + ')');
  const isCan = /^[6-9A-C]$/i.test(state.proto || '') || hexLines(r).some(h => h.startsWith(resp) && h.length % 4 === 0);
  // Agrupa em mensagens: uma linha começando com 43/47 abre uma nova (uma por ECU)
  const msgs = [];
  for (const h of hexLines(r)){ if (h.startsWith(resp)) msgs.push(h); else if (msgs.length) msgs[msgs.length - 1] += h; }
  const codes = new Set();
  for (const m of msgs){
    const b = bytesOf(m);
    const start = isCan ? 2 : 1, count = isCan ? b[1] : Infinity;
    for (let i = start, k = 0; i + 1 < b.length && k < count; i += 2, k++){ const c = decodeDTC(b[i], b[i + 1]); if (c) codes.add(c); }
  }
  diag[DTC_KEY[mode]] = [...codes].map(c => ({ codigo: c, tipo: dtcInfo(c), significado: dtcPlain(c)?.[0] || null }));
  return [...codes];
}
async function readDTC(mode){ renderDTC(mode, await fetchDTC(mode)); }
const dtcRow = c => '<div class="dtc"><b>' + c + '</b>' + (dtcPlain(c) ? '<span class="dtc-main">' + esc(dtcPlain(c)[0]) + '</span>' : '') +
  '<span class="dtc-type">' + esc(dtcInfo(c)) + '</span><a href="https://www.google.com/search?q=' + c + '+OBD2" target="_blank" rel="noopener">pesquisar</a></div>';
const dtcNone = (title, text) => '<div class="sstatus s-ok"><div class="sicon" aria-hidden="true">✓</div><div><b>' + title + '</b>' + (text ? '<p>' + text + '</p>' : '') + '</div></div>';
const DTC_TITLE = { '03': 'Falhas confirmadas', '07': 'Falhas em observação', '0A': 'Falhas permanentes' };
const DTC_HINT = { '03': 'A central confirmou o defeito. Costuma acender a luz de injeção.',
  '07': 'A central viu o problema pelo menos uma vez e ainda está confirmando.',
  '0A': 'Só saem sozinhas, depois que a central confirma rodando que o defeito foi resolvido.' };
function renderDTC(mode, list){
  const codes = [...new Set(list)];
  $('dtcOut').innerHTML = '<h3>' + DTC_TITLE[mode] + '</h3>' + (codes.length ? codes.map(dtcRow).join('')
    : dtcNone('Nenhuma falha ' + (mode === '03' ? 'confirmada' : 'em observação')));
}
// Uma leitura só: confirmadas (03), em observação (07) e permanentes (0A, nem todo carro tem)
async function readAllDTC(){
  const got = {};
  got['03'] = await fetchDTC('03');
  got['07'] = await fetchDTC('07').catch(() => []);
  got['0A'] = await fetchDTC('0A').catch(() => null);
  const when = 'Verificado às ' + new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + '.';
  const parts = Object.entries(got).filter(([, l]) => l?.length);
  $('dtcOut').innerHTML = !parts.length
    ? dtcNone('Nenhuma falha encontrada', when + ' Nada confirmado, nada em observação' + (got['0A'] ? ', nada permanente' : '') + '.')
    : '<p class="small muted">' + when + '</p>' + parts.map(([m, l]) => '<h3>' + DTC_TITLE[m] + ' (' + l.length + ')</h3><p class="small muted">' + DTC_HINT[m] + '</p>' + l.map(dtcRow).join('')).join('');
}
$('btnDtc').onclick = () => readAllDTC().catch(e => { log('⚠ ' + e.message); $('dtcOut').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
$('btnDtcClear').onclick = async () => {
  if (!confirm('Apagar as falhas?\n\nIsso apaga a luz de injeção e zera os monitores de prontidão. O defeito continua lá: se não for resolvido, a luz volta a acender.\n\nFaça com a chave em ON e o motor DESLIGADO.')) return;
  const r = first(await cmd('04', 10000).catch(e => [e.message]));
  alert(ERR.test(r) ? 'O carro recusou: ' + r : 'Falhas apagadas.');
  $('dtcOut').innerHTML = '<div class="empty">Falhas apagadas. Toque em “Verificar falhas” para conferir.</div>';
};

async function ensurePids(){
  const show = s => $('dtcOut').innerHTML = '<div class="empty">' + esc(s) + '</div>';
  const pids = await loadPids(show).catch(() => null);
  if (!pids){ const m = 'O carro não respondeu. Confira se a chave está em ON e tente de novo.'; show(m); throw new Error(m); }
  return pids;
}
async function readMonitors(){
  await ensurePids();
  const b = await pid('01');
  if (!b || b.length < 4){ $('dtcOut').innerHTML = '<div class="empty">O carro não informou os monitores.</div>'; return; }
  const rows = readiness(b);
  ficha.monitores = diag.monitores = Object.fromEntries(rows);
  diag.luzInjecao = b[0] & 0x80 ? 'ACESA' : 'apagada'; diag.qtdCodigos = b[0] & 0x7F;
  $('dtcOut').innerHTML = '<h3>Monitores de prontidão</h3>' +
    '<div class="mon"><span>Luz de injeção</span><b class="' + (b[0] & 0x80 ? 'warn">ACESA' : 'ok">apagada') + '</b></div>' +
    rows.map(([n, s]) => '<div class="mon"><span>' + n + '</span><b class="' + (s === 'pronto' ? 'ok' : 'warn') + '">' + s + '</b></div>').join('') +
    '<p class="small muted">“Incompleto” é normal logo depois de apagar códigos ou desligar a bateria. A ECU termina os testes depois de alguns dias rodando.</p>';
}
const FREEZE = [0x03, 0x04, 0x05, 0x06, 0x07, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x11, 0x42];
async function readFreeze(){
  const pids = await ensurePids();
  const get = async p => {
    const key = '42' + hex2(p);
    const h = hexLines(await cmd('02' + hex2(p) + '00', 5000)).find(x => x.startsWith(key));
    return h ? bytesOf(h.slice(6)) : null;
  };
  const d = await get(0x02);
  const dtc = d && d.length >= 2 ? decodeDTC(d[0], d[1]) : null;
  diag.congelamento = dtc ? { codigo: dtc } : 'nenhum';
  if (!dtc){ $('dtcOut').innerHTML = '<div class="empty">Nenhum congelamento salvo (não há falha registrada).</div>'; return; }
  const rows = [];
  for (const p of FREEZE){
    if (pids?.size && !pids.has(p)) continue;
    const v = fmtPid(p, await get(p).catch(() => null));
    if (v != null) rows.push([PIDS[p].name, v + (PIDS[p].unit ? ' ' + PIDS[p].unit : '')]);
  }
  diag.congelamento.sensores = Object.fromEntries(rows);
  $('dtcOut').innerHTML = '<h3>Retrato da falha ' + dtc + '</h3>' +
    '<p class="small muted">Retrato dos sensores no instante em que a falha foi registrada.</p>' +
    '<dl class="kv">' + rows.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>';
}
$('btnMon').onclick = () => readMonitors().catch(e => log('⚠ ' + e.message));
$('btnFreeze').onclick = () => readFreeze().catch(e => log('⚠ ' + e.message));

/* ============ Referência: pinagem ============ */
const PINS = {
  1:['oem','Livre para a montadora'], 2:['j1850','SAE J1850 Bus +'], 3:['oem','Livre para a montadora'],
  4:['gnd','Terra do chassi'], 5:['gnd','Terra de sinal'], 6:['can','CAN High (ISO 15765-4)'],
  7:['kl','Linha K (ISO 9141-2 / KWP2000)'], 8:['oem','Livre para a montadora'], 9:['oem','Livre para a montadora'],
  10:['j1850','SAE J1850 Bus −'], 11:['oem','Livre para a montadora'], 12:['oem','Livre para a montadora'],
  13:['oem','Livre para a montadora'], 14:['can','CAN Low (ISO 15765-4)'], 15:['kl','Linha L (ISO 9141-2 / KWP2000)'],
  16:['pwr','+12 V da bateria (sempre ligado) · é o que o ATRV mede']
};
const PIN_COLOR = { pwr:'var(--bad)', gnd:'var(--gray)', can:'var(--lcd)', kl:'var(--ok)', j1850:'var(--blue)', oem:'var(--panel)' };
$('pins').innerHTML = Object.entries(PINS).map(([n, [t, d]]) => {
  n = +n; const x = 50 + ((n - 1) % 8) * 40, y = n <= 8 ? 55 : 112;
  return '<g><title>Pino ' + n + ': ' + d + '</title><circle cx="' + x + '" cy="' + y + '" r="15" fill="' + PIN_COLOR[t] +
    '" stroke="var(--line)" stroke-width="2"/><text x="' + x + '" y="' + y + '"' + (t === 'oem' ? ' class="oem"' : '') + '>' + n + '</text></g>';
}).join('');
$('pinTable').innerHTML = '<tr><th>Pino</th><th>Função</th></tr>' + Object.entries(PINS).filter(([, [t]]) => t !== 'oem')
  .map(([n, [t, d]]) => '<tr><td><b style="color:' + PIN_COLOR[t] + '">' + n + '</b></td><td>' + d + '</td></tr>').join('') +
  '<tr><td class="muted">1, 3, 8, 9, 11–13</td><td class="muted">Livres para a montadora (diagnóstico próprio da marca)</td></tr>';

/* ============ Log / manual ============ */
$('btnLogClr').onclick = () => { logLines.length = 0; $('logOut').textContent = ''; saveLog(); };
$('btnLogCopy').onclick = async () => {
  const ok = await copyText(logLines.join('\n')), b = $('btnLogCopy');
  b.textContent = ok ? 'Copiado ✓' : 'Não consegui copiar'; setTimeout(() => b.textContent = 'Copiar log', 2000);
};
// O fim do log fica guardado neste aparelho: quem fecha o app depois de dirigir ainda consegue ver o que falhou
const LOG_KEY = 'elm327.log';
function saveLog(){ try { if (logLines.length) localStorage.setItem(LOG_KEY, JSON.stringify(logLines.slice(-500))); else localStorage.removeItem(LOG_KEY); } catch {} }
function loadLog(){
  try {
    const old = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
    if (!Array.isArray(old) || !old.length) return;
    logLines.push(...old.filter(l => typeof l === 'string'));
    log('──── app aberto em ' + new Date().toLocaleString() + ' ────');
  } catch {}
}
loadLog();
addEventListener('pagehide', saveLog);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveLog(); });
addEventListener('disconnected', saveLog);
$('logPoll').onchange = e => logPoll = e.target.checked;
async function sendManual(){
  const c = $('manCmd').value.trim().toUpperCase(); if (!c) return;
  await cmd(c, 10000).catch(e => log('⚠ ' + e.message));
  $('manCmd').select();
}
$('btnMan').onclick = sendManual;
$('manCmd').addEventListener('keydown', e => { if (e.key === 'Enter' && link) sendManual(); });

/* ============ Exportar JSON / Perguntar à IA ============ */
const num = v => typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
const label = p => PIDS[p].name + (PIDS[p].unit ? ' (' + PIDS[p].unit + ')' : '');
function stats(arr){
  const n = arr.filter(x => typeof x === 'number');
  if (!n.length) return null;
  return { min: Math.min(...n), media: +(n.reduce((a, b) => a + b, 0) / n.length).toFixed(3), max: Math.max(...n), amostras: n.length };
}
const fichaData = () => ({
  ...ficha,
  pidsSuportados: state.pids ? [...state.pids].filter(p => p % 0x20).sort((a, b) => a - b).map(p => ({ pid: '01' + hex2(p), nome: PIDS[p]?.name || null })) : null
});
function sensoresData(){
  const rows = csv.rows.map(r => r.map(v => v === '' ? null : num(v)));
  const last = Object.entries(lastVals);
  return {
    cicloMedio_s: cycleN ? +(cycleSum / cycleN).toFixed(1) : null,
    ultimaLeitura: last.length ? { hora: lastAt, valores: Object.fromEntries(last.map(([p, v]) => [label(p), v == null ? 'não suportado' : num(v)])) } : null,
    gravacao: rows.length ? {
      referencias: Object.fromEntries(csv.cols.filter(p => PIDS[p].ref).map(p => [label(p), PIDS[p].ref])),
      colunas: ['Hora', ...csv.cols.map(label)],
      resumo: Object.fromEntries(csv.cols.map((p, i) => [label(p), stats(rows.map(r => r[i + 1]))]).filter(([, s]) => s)),
      linhas: rows
    } : null
  };
}
const tensaoData = () => ({
  unidade: 'V', resumo: stats(samples),
  colunas: ['Hora', 'Tensão (V)'], linhas: samples.map((v, i) => [sampleTimes[i], v])
});
const EXPORTS = {
  tensao: ['Tensão da bateria (ATRV)', tensaoData],
  ficha: ['Ficha do adaptador e do veículo', fichaData],
  sensores: ['Sensores ao vivo (OBD-II modo 01)', sensoresData],
  falhas: ['Códigos de falha, monitores e congelamento', () => diag],
  log: ['Log de comunicação com o ELM327', () => ({ linhas: logLines })],
  tudo: ['Relatório completo', () => ({ ficha: fichaData(), falhas: diag, sensores: sensoresData(), tensao: tensaoData() })]
};
function pack(k){
  const [titulo, fn] = EXPORTS[k];
  return {
    app: 'ELM327 Scanner', conteudo: titulo, geradoEm: new Date().toISOString(),
    veiculo: profName(),
    adaptador: ficha.adaptador['Versão (ATI)'] || null,
    protocolo: ficha.veiculo['Protocolo'] || PROTO[state.proto] || null,
    dados: fn()
  };
}
function aiPrompt(k){
  const p = pack(k);
  return 'Você é um mecânico especialista em injeção eletrônica e diagnóstico OBD-II. ' +
    'Analise os dados abaixo, lidos com um adaptador ELM327 pelo OBD-II genérico' + (p.veiculo ? ' de um ' + p.veiculo : '') + '.\n\n' +
    'Responda em português, de forma objetiva:\n' +
    '1. O que está normal\n2. O que está fora do esperado, citando os valores\n' +
    '3. Causas prováveis, da mais para a menos provável\n4. Que teste fazer para confirmar antes de trocar peças\n\n' +
    'Cuidados: o OBD genérico só enxerga a central do motor. Os sensores são lidos um por vez (veja cicloMedio_s), ' +
    'então não tire conclusões sobre a velocidade de resposta de um sensor mais rápido que esse intervalo. ' +
    'Se faltar algum dado para concluir, diga qual leitura devo fazer.\n\n' +
    'Dados (JSON):\n' + JSON.stringify(p);
}
async function copyText(t){ try { await navigator.clipboard.writeText(t); return true; } catch { return false; } }
const AIS = [['ChatGPT', 'https://chatgpt.com/?q=', true], ['Claude', 'https://claude.ai/new?q=', true], ['Gemini', 'https://gemini.google.com/app', false]];
async function exportAction(k, action, out){
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  if (action === 'dl'){ download('elm327-' + k + '-' + stamp + '.json', JSON.stringify(pack(k), null, 2), 'application/json'); return; }
  if (action === 'copy'){
    out.textContent = await copyText(JSON.stringify(pack(k))) ? 'Dados copiados.' : 'Não consegui copiar. Use “Baixar arquivo”.';
    return;
  }
  const text = aiPrompt(k);
  // No celular, a folha de compartilhar abre direto o app do ChatGPT, Gemini ou Claude
  if (navigator.share && matchMedia('(pointer: coarse)').matches){
    try { await navigator.share({ text }); out.textContent = ''; return; }
    catch (e){ if (e.name === 'AbortError') return; }
  }
  const copied = await copyText(text);
  const fits = encodeURIComponent(text).length <= 8000;
  if (!copied && !fits) download('pergunta-ia-' + stamp + '.txt', text);
  out.innerHTML = (copied ? 'Pergunta e dados copiados. ' : !fits ? 'Baixei a pergunta em .txt. ' : '') +
    'Abra uma IA' + (fits ? '' : ' e cole o texto') + ': ' +
    AIS.map(([n, u, q]) => '<a target="_blank" rel="noopener" href="' + esc(u + (q && fits ? encodeURIComponent(text) : '')) + '">' + n + '</a>' +
      (fits && !q ? ' (cole o texto)' : '')).join(' · ');
}


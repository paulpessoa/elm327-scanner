import { ApiError } from './http.js';
import { LIVE, hasNul, jsonbTextBytes } from './limits.js';
import { containsGps, containsVin } from './privacy.js';

export const bad = (message, code = 'invalid_request') => new ApiError(400, code, message);

export function text(value, field, max, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw bad(`Campo "${field}" inválido.`);
  return value.trim();
}

export function email(value) {
  const e = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('E-mail inválido.', 'invalid_email');
  return e;
}

export function bool(value, field) {
  if (typeof value !== 'boolean') throw bad(`Campo "${field}" deve ser true ou false.`);
  return value;
}

export function itemInput(b) {
  if (!['log', 'trip', 'report'].includes(b.kind)) throw bad('Campo "kind" inválido.');
  if (typeof b.clientId !== 'string' || !/^[\w:.-]{1,100}$/.test(b.clientId)) throw bad('Campo "clientId" inválido.');
  let startedAt = null;
  if (b.startedAt !== undefined && b.startedAt !== null) {
    const d = new Date(b.startedAt);
    if (Number.isNaN(d.getTime())) throw bad('Campo "startedAt" inválido.');
    startedAt = d.toISOString();
  }
  const vin = text(b.vin, 'vin', 17, { optional: true });
  if (vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw bad('Campo "vin" inválido.');
  return {
    clientId: b.clientId,
    kind: b.kind,
    title: text(b.title, 'title', 120),
    carLabel: text(b.carLabel, 'carLabel', 60, { optional: true }),
    vin,
    startedAt,
  };
}

/* ---- Ao vivo (docs/api.md). Só passa o que está aqui: campo a mais do cliente é descartado. ---- */
const SENSOR_KEY = /^(?!__proto__$)[\w.:-]{1,40}$/;
const EPOCH_MS = [Date.UTC(2000, 0, 1), Date.UTC(2100, 0, 1)];
const END_REASONS = ['trip_end', 'disconnected', 'user', 'max', 'idle'];  // 'quota' e 'server' são só do servidor

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, lo = -Infinity, hi = Infinity) => Number.isFinite(v) && v >= lo && v <= hi;
const str = (v, max) => typeof v === 'string' && v.length <= max && v.isWellFormed();
const scalar = v => v === null || num(v) || str(v, 60);
function need(ok, field) {
  if (!ok) throw bad(`Campo "${field}" inválido.`);
}

/** VIN nunca entra no ao vivo, nem com o termo. NUL o Postgres recusa. */
function liveSafe(value) {
  if (hasNul(value)) throw new ApiError(422, 'invalid_request', 'Dados recusados (caractere nulo).');
  if (containsVin(value)) throw new ApiError(422, 'vin_not_allowed', 'VIN não vai no ao vivo.');
}
/** Posição só viaja em `g`, onde o store confere o termo. */
function noGps(value) {
  if (containsGps(value)) throw new ApiError(422, 'gps_not_allowed', 'GPS fora do campo "g".');
}

export function liveSessionInput(b) {
  need(typeof b.clientId === 'string' && /^[\w:.-]{1,128}$/.test(b.clientId), 'clientId');
  const carLabel = typeof b.carLabel === 'string' && !b.carLabel.trim() ? null : text(b.carLabel, 'carLabel', 60, { optional: true });
  const raw = b.keys ?? {};
  need(isObject(raw), 'keys');
  const keys = Object.fromEntries(Object.entries(raw).map(([k, d]) => {
    need(SENSOR_KEY.test(k) && isObject(d) && str(d.name, 80) && str(d.unit ?? '', 20), 'keys');
    return [k, { name: d.name, unit: d.unit ?? '' }];
  }));
  liveSafe([b.clientId, carLabel, keys]);
  noGps(keys);
  need(carLabel === null || carLabel.isWellFormed(), 'carLabel');
  if (jsonbTextBytes(JSON.stringify(keys)) > LIVE.keysBytes) throw new ApiError(413, 'payload_too_large', 'Envio grande demais.');
  return { clientId: b.clientId, carLabel, keys };
}

const EVENT_VALUE = {
  link: v => need(['up', 'down', 'lost'].includes(v), 'e') ?? v,
  trip: v => need(['start', 'end'].includes(v), 'e') ?? v,
  alert: v => {
    need(isObject(v) && typeof v.k === 'string' && SENSOR_KEY.test(v.k) && str(v.kind, 20) && scalar(v.v ?? null), 'e');
    return { k: v.k, kind: v.kind, v: v.v ?? null };
  },
  dtc: v => {
    need(isObject(v) && Array.isArray(v.codes) && v.codes.length <= 64 && v.codes.every(c => str(c, 16)), 'e');
    return { codes: v.codes };
  },
  acc: v => need(num(v), 'e') ?? v,
  brk: v => need(num(v), 'e') ?? v,
  crv: v => need(num(v), 'e') ?? v,
};

function liveEvent(e) {
  need(Array.isArray(e) && e.length === 3 && num(e[0], ...EPOCH_MS) && typeof e[1] === 'string' && Object.hasOwn(EVENT_VALUE, e[1]), 'e');
  const value = EVENT_VALUE[e[1]](e[2]);
  need(jsonbTextBytes(JSON.stringify(value)) <= LIVE.eventBytes, 'e');
  return [e[0], e[1], value];
}

function liveFrame(f) {
  need(isObject(f) && Number.isInteger(f.seq) && num(f.seq, 0, LIVE.frameMaxSeq), 'seq');
  need(num(f.t, ...EPOCH_MS), 't');
  const v = f.v ?? {};
  need(isObject(v) && Object.entries(v).every(([k, x]) => SENSOR_KEY.test(k) && scalar(x)), 'v');
  const out = { seq: f.seq, t: f.t, v };
  if (f.g !== undefined && f.g !== null) {
    const [lat, lon, acc] = Array.isArray(f.g) && f.g.length === 3 ? f.g : [];
    need(num(lat, -90, 90) && num(lon, -180, 180) && (acc === null || num(acc, 0)), 'g');
    out.g = [lat, lon, acc];
  }
  const events = f.e ?? [];
  need(Array.isArray(events) && events.length <= LIVE.eventsPerFrame, 'e');
  if (events.length) out.e = events.map(liveEvent);
  // O banco corta cada quadro em 16 KB (texto do jsonb): a memória tem de recusar o mesmo
  if (jsonbTextBytes(JSON.stringify({ v, g: out.g })) > LIVE.batchBytes) throw new ApiError(413, 'payload_too_large', 'Envio grande demais.');
  return out;
}

export function liveFramesInput(b) {
  need(Array.isArray(b.frames) && b.frames.length >= 1 && b.frames.length <= LIVE.framesPerBatch, 'frames');
  const frames = b.frames.map(liveFrame);
  const data = frames.map(f => [f.v, f.e ?? []]);
  liveSafe(data);
  noGps(data);
  return frames;
}

export function liveEndReason(b) {
  need(END_REASONS.includes(b.reason), 'reason');
  return b.reason;
}

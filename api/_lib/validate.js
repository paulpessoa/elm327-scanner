import { ApiError } from './http.js';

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

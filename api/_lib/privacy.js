// GPS e VIN: recusa no envio sem consentimento e apaga na visualização por link.
// É uma rede de segurança; quem retira os dados antes de enviar é o cliente.
const GPS_KEY = /^(lat|lon|lng|latitude|longitude)$/i;
const VIN_KEY = /(^|[^a-z])(vin|chassi)($|[^a-z])/i;
// 17 caracteres de VIN, com ao menos uma letra fora de A-F (para não pegar hexadecimal cru) e 3 dígitos
const VIN_TEXT = /(?<![A-Z0-9])(?=[A-HJ-NPR-Z0-9]{0,16}[G-Z])(?=(?:[A-Z]*[0-9]){3})[A-HJ-NPR-Z0-9]{17}(?![A-Z0-9])/g;
const VIN_REPLY = /←.*49\s?02/;   // linha do log com a resposta crua do modo 09 02

const vinValue = v => v !== null && v !== '' && !(typeof v === 'string' && /^não informado/i.test(v));
const isGpsSample = v => Array.isArray(v) && v[1] === 'g:pos';
const hasVinText = s => VIN_REPLY.test(s) || s.search(VIN_TEXT) !== -1;

function some(value, test) {
  if (test(null, value)) return true;
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(([k, v]) => (!Array.isArray(value) && test(k, v)) || some(v, test));
}

export const containsGps = value =>
  some(value, (k, v) => v === 'g:pos' || (k !== null && (k === 'g:pos' || (GPS_KEY.test(k) && v !== null))));

export const containsVin = value =>
  some(value, (k, v) => (k !== null && VIN_KEY.test(k) && vinValue(v)) || (typeof v === 'string' && hasVinText(v)));

/** Cópia sem GPS e/ou VIN, conforme as opções. */
export function scrub(value, hide) {
  if (typeof value === 'string') {
    if (!hide.vin) return value;
    if (VIN_REPLY.test(value)) return '[resposta com VIN oculta]';
    return value.replace(VIN_TEXT, '[VIN oculto]');
  }
  if (Array.isArray(value)) {
    return value.filter(v => !(hide.gps && (isGpsSample(v) || v === 'g:pos'))).map(v => scrub(v, hide));
  }
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([k]) => !(hide.gps && (GPS_KEY.test(k) || k === 'g:pos')))
    .map(([k, v]) => [k, hide.vin && VIN_KEY.test(k) && vinValue(v) ? null : scrub(v, hide)]));
}

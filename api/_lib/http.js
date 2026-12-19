/** Erro que vira resposta `{error:{code,message}}`. */
export class ApiError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const BASE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };

export function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE, 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

export const errorResponse = e => json(e.status, { error: { code: e.code, message: e.message } }, e.headers);

/** Lê o corpo contando bytes e corta antes do JSON.parse. */
export async function readJson(request, maxBytes) {
  const tooLarge = () => new ApiError(413, 'payload_too_large', 'Envio grande demais.');
  if (Number(request.headers.get('content-length')) > maxBytes) throw tooLarge();
  const parts = [];
  let bytes = 0;
  if (request.body) {
    for await (const part of request.body) {
      bytes += part.byteLength;
      if (bytes > maxBytes) throw tooLarge();
      parts.push(part);
    }
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
    if (value === null || typeof value !== 'object') throw new Error('not an object');
    return { value, bytes };
  } catch {
    throw new ApiError(400, 'invalid_json', 'JSON inválido.');
  }
}

/** Contra CSRF: escrita exige JSON e, se o navegador mandar Origin, tem de ser o nosso. */
export function assertSameOrigin(request, host) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) {
    throw new ApiError(415, 'unsupported_media_type', 'Envie como application/json.');
  }
  const origin = request.headers.get('origin');
  if (!origin) return;
  let originHost = null;
  try { originHost = new URL(origin).host; } catch { /* "null" etc. */ }
  if (originHost !== host) throw new ApiError(403, 'forbidden_origin', 'Origem não permitida.');
}

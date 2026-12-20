// E-mail do código de login (HTML + texto puro), no lugar do e-mail padrão do Neon Auth (webhook send.otp).
// Sem imagem, fonte ou CSS externo: muitos clientes bloqueiam, e um pixel remoto avisaria quando o e-mail foi aberto.
// Layout em tabela com estilo inline e bgcolor, porque Outlook e Gmail ignoram boa parte do CSS.
// Cores do docs/design-system.md: fundo --bg, cartão --panel, caixa do código --panel2, código em --lcd.

const C = { bg: '#1b2430', panel: '#243140', face: '#0f151c', line: '#34465a', text: '#e9e6de', muted: '#93a1b1', lcd: '#ffb000' };
const SANS = "system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,Menlo,Consolas,'Courier New',monospace";
export const APP_NAME = 'ELM327 Scanner';

// Texto de cada tipo de código que o Neon Auth manda. Desconhecido cai no de entrar.
const COPY = {
  'sign-in': {
    subject: 'Seu código para entrar no ELM327 Scanner',
    title: 'Seu código de acesso',
    intro: 'Digite este código no app para entrar na sua conta.',
  },
  'email-verification': {
    subject: 'Confirme seu e-mail no ELM327 Scanner',
    title: 'Confirme seu e-mail',
    intro: 'Digite este código no app para confirmar seu e-mail.',
  },
  'forget-password': {
    subject: 'Código para trocar a senha do ELM327 Scanner',
    title: 'Trocar a senha',
    intro: 'Digite este código no app para criar uma senha nova.',
  },
};

/** Escapa para texto e atributo HTML. Tudo o que entra no HTML passa por aqui, até o que já foi validado. */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"'`=]/g, ch => `&#${ch.charCodeAt(0)};`);
}

/**
 * Minutos de validade a partir dos dois horários do evento (não do relógio daqui, que pode estar à frente).
 * @returns {number|null} null se não der para calcular com segurança
 */
export function validityMinutes(expiresAt, sentAt) {
  const end = Date.parse(expiresAt), start = Date.parse(sentAt);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  const minutes = Math.round((end - start) / 60_000);
  return minutes >= 1 && minutes <= 24 * 60 ? minutes : null;
}

const validityText = minutes =>
  minutes === null ? 'Ele vale por poucos minutos.' : `Ele vale por ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;

/**
 * @param {{code: string, type?: string, minutes?: number|null}} input `code` já validado (só dígitos)
 * @returns {{subject: string, html: string, text: string}}
 */
export function renderOtpEmail({ code, type = 'sign-in', minutes = null }) {
  const copy = COPY[type] || COPY['sign-in'];
  const validity = validityText(minutes);
  const ignore = 'Se não foi você que pediu, ignore este e-mail. Sem o código, ninguém entra na sua conta.';
  const never = 'Nunca pedimos este código por telefone, WhatsApp ou mensagem.';
  const footer = 'E-mail automático, não precisa responder.';
  const e = escapeHtml;

  const text = [
    APP_NAME, '', copy.title, '', copy.intro, '', `Código: ${code}`, '', validity, '', ignore, never, '', '--', footer,
  ].join('\n');

  const p = (content, extra = '') =>
    `<p style="margin:0 0 16px;font-family:${SANS};font-size:15px;line-height:1.5;color:${C.muted};${extra}">${content}</p>`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>${e(copy.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:${C.bg};" bgcolor="${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.bg};">${e(copy.intro)} ${e(validity)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.bg}" style="background-color:${C.bg};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
<tr><td style="padding:0 4px 16px;font-family:${SANS};font-size:13px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${C.lcd};">
<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background-color:${C.lcd};margin-right:8px;vertical-align:middle;"></span><span style="vertical-align:middle;">${e(APP_NAME)}</span>
</td></tr>
<tr><td bgcolor="${C.panel}" style="background-color:${C.panel};border:1px solid ${C.line};border-radius:16px;padding:28px 24px;">
<h1 style="margin:0 0 8px;font-family:${SANS};font-size:22px;line-height:1.3;font-weight:700;color:${C.text};">${e(copy.title)}</h1>
${p(e(copy.intro), 'margin-bottom:20px;')}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td align="center" bgcolor="${C.face}" style="background-color:${C.face};border:1px solid ${C.line};border-radius:12px;padding:20px 12px;">
<div style="font-family:${MONO};font-size:40px;line-height:1.1;font-weight:700;letter-spacing:10px;color:${C.lcd};padding-left:10px;font-variant-numeric:tabular-nums;" aria-label="Código ${e(code.split('').join(' '))}">${e(code)}</div>
</td></tr>
</table>
${p(`<strong style="color:${C.text};">${e(validity)}</strong>`, 'margin-top:16px;')}
${p(e(ignore).replace('e-mail', '<span style="white-space:nowrap;">e-mail</span>'))}
${p(e(never), 'margin-bottom:0;')}
</td></tr>
<tr><td style="padding:16px 4px 0;font-family:${SANS};font-size:12px;line-height:1.5;color:${C.muted};">${e(footer)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
  return { subject: copy.subject, html, text };
}

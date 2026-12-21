// Ofertas do Mecânico IA: um plano em três durações, pago em links do Stripe (Payment Links). Os links e o portal
// vêm do ambiente; só o endereço do próprio Stripe é aceito, e sem ele a oferta sai sem botão (url null).
const PLANS = [
  { id: 'monthly', months: 1, price: '19,90', env: 'MONTHLY' },
  { id: 'semiannual', months: 6, price: '16,90', env: 'SEMIANNUAL' },
  { id: 'annual', months: 12, price: '14,90', env: 'ANNUAL' },
];

// Dinheiro em centavos (inteiro). Preço por mês mal escrito no ambiente cai no padrão.
const cents = (value, dflt) => Number((/^\d{1,4},\d{2}$/.test(value) && /[1-9]/.test(value) ? value : dflt).replace(',', ''));
const money = c => Math.floor(c / 100) + ',' + String(c % 100).padStart(2, '0');

function payLink(link, { id, email }) {
  if (typeof link !== 'string' || !link.startsWith('https://buy.stripe.com/')) return null;
  const url = new URL(link);
  url.searchParams.set('client_reference_id', id);   // é por ele que o webhook sabe quem pagou
  if (email) url.searchParams.set('prefilled_email', email);
  return url.href;
}

export function offers(env, user) {
  const prices = PLANS.map(p => cents(env['AI_PRICE_' + p.env], p.price));
  return PLANS.map((p, i) => ({
    id: p.id, months: p.months, perMonth: money(prices[i]), total: money(prices[i] * p.months),
    savePct: Math.max(0, Math.floor((prices[0] - prices[i]) * 100 / prices[0])),
    url: payLink(env['STRIPE_LINK_' + p.env], user),
  }));
}

export const portalUrl = env => (env.STRIPE_PORTAL_URL?.startsWith('https://billing.stripe.com/') ? env.STRIPE_PORTAL_URL : null);

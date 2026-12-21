// Libera o Mecânico IA para uma conta, enquanto não há gateway de pagamento.
//   DATABASE_URL_BILLING=postgres://app_billing:...@.../neondb node scripts/grant-ai.mjs <user_id> [dias=30] [perguntas=30]
//   dias 0 = encerra agora. O <user_id> aparece para o usuário na tela do Mecânico IA ("Seu ID").
// O gateway vai usar a mesma função do banco (app.ai_grant), com o id do evento para não repetir.
import { createRequire } from 'node:module';

const [user, days = '30', questions = '30'] = process.argv.slice(2);
const url = process.env.DATABASE_URL_BILLING;
if (!user || !url || !/^\d{1,4}$/.test(days) || !/^\d{1,3}$/.test(questions)) {
  console.error('uso: DATABASE_URL_BILLING=... node scripts/grant-ai.mjs <user_id> [dias] [perguntas por mês]');
  process.exit(1);
}
const { neon } = createRequire(new URL('../api/package.json', import.meta.url))('@neondatabase/serverless');
const [{ r }] = await neon(url)`select app.ai_grant(${user}, 'mecanico', ${days === '0' ? 'past_due' : 'active'},
  now() + make_interval(days => ${Number(days)}::int), ${Number(questions)}::int, 'manual', null, null) as r`;
console.log(r);
process.exit(r === 'ok' ? 0 : 1);

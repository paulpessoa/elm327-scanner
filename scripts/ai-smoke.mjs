// Uma pergunta real ao modelo, com os mesmos parâmetros da rota. Gasta alguns centavos.
//   node --env-file=.env.local scripts/ai-smoke.mjs
import { createAskModel } from '../api/_lib/gemini.js';
import { SYSTEM } from '../api/_lib/ai.js';
import { AI, aiGate } from '../api/_lib/limits.js';

const env = { ...process.env, AI_ENABLED: '1' };
const gate = aiGate(env);
if (!gate) { console.error('Falta GEMINI_API_KEY ou há AI_* inválido.'); process.exit(1); }
const started = Date.now();
try {
  const r = await createAskModel(env)({
    model: gate.model, maxTokens: AI.maxTokens, system: SYSTEM, effort: gate.effort,
    messages: [{ role: 'user', content: '<dados>{"Bateria (V)":13.1,"motor":"ligado"}</dados>\n\nComo está a bateria?' }],
  });
  console.log(r.text);
  console.log({ model: r.model, stop_reason: r.stop_reason, usage: r.usage, ms: Date.now() - started,
    usd: (r.usage.input_tokens * gate.priceIn + r.usage.output_tokens * gate.priceOut) / 1e6 });
} catch (e) { console.error('falhou:', e.kind, e.status ?? ''); process.exit(1); }

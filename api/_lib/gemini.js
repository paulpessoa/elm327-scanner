// A única parte que conhece o provedor de IA (Gemini, REST `generateContent`): sem pacote novo.
// Entrada e saída são neutras, para trocar de provedor sem mexer em ai.js.
import { AI } from './limits.js';

const URL_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
const failure = (kind, status) => Object.assign(new Error('model call failed'), { kind, status });

/**
 * Uma pergunta ao modelo. Falhas viram `{kind: 'timeout' | 'upstream', status}`: no timeout a chamada pode ter
 * sido cobrada; nas outras, não.
 */
export function createAskModel(env, { fetch: send = fetch } = {}) {
  return async function askModel({ model, system, messages, maxTokens, effort }) {
    let data;
    try {
      const res = await send(URL_BASE + encodeURIComponent(model) + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        signal: AbortSignal.timeout(AI.timeoutMs),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
          generationConfig: { maxOutputTokens: maxTokens, thinkingConfig: { thinkingLevel: effort } },
        }),
      });
      if (!res.ok) throw failure('upstream', res.status);
      data = await res.json();
    } catch (e) {
      if (e?.kind) throw e;
      throw failure(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'upstream');
    }
    const candidate = data.candidates?.[0], finish = candidate?.finishReason, u = data.usageMetadata;
    // Sem candidato ou parado por filtro = recusa
    const stop = finish === 'STOP' ? 'end_turn' : finish === 'MAX_TOKENS' ? 'max_tokens' : 'refusal';
    return {
      model: data.modelVersion ?? model,
      stop_reason: stop,
      text: (candidate?.content?.parts ?? []).filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('').trim(),
      // O pensamento é cobrado como saída
      usage: u ? { input_tokens: u.promptTokenCount ?? 0, output_tokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) } : null,
    };
  };
}

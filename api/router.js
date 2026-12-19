// Todas as rotas menos /api/health caem aqui (rewrite no vercel.json). Uma função só: o store em memória
// e a chave do stub ficam na mesma instância e não esbarramos no limite de funções do plano Hobby.
import { handle } from './_lib/instance.js';

export default { fetch: handle };

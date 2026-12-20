# Ao vivo e MCP

> Status em 20/12/2026: **implementado** (branch `feat/ao-vivo`), desligado por padrão e fechado em caso de dúvida. Só
> funciona com `LIVE_ENABLED=1` no servidor e o `user_id` da conta em `LIVE_ALLOWED_USERS`. Para ir ao ar em produção
> falta aplicar `db/002_live_mcp.sql` e definir essas variáveis. O contrato vigente é o de [api.md](api.md): onde o
> desenho abaixo diferir, valem o código e o `api.md`.
>
> Este documento guarda o desenho, as razões e o roteiro. Para conectar um agente, ver [mcp.md](mcp.md).

## 1. O pedido e a resposta curta

O dono quer conectar o Claude Code (ou outro agente) e acompanhar em tempo real a viagem e o funcionamento do
carro, e quer saber se o envio é "realtime", se precisa de WebSocket e como ficar quase instantâneo sem
sobrecarregar o servidor.

Resposta curta:

- **O app já é tempo real dentro do aparelho.** O laço de leitura (`js/engine.js`) publica cada valor em
  memória na hora (`store.set` → `emit('value')`), e a gravação local (`js/rec.js`) fecha um pedaço no IndexedDB a
  cada 5 s. Sem o ao vivo, a nuvem só recebe a viagem **depois** que termina, pela fila (`js/cloud.js`, store
  `outbox`).
- **Não precisa de WebSocket na v1.** A Vercel aceita WebSocket com Fluid compute, mas no plano Hobby a conexão
  cai aos 300 s, a distribuição entre instâncias pede Redis, e a memória é cobrada enquanto a conexão fica aberta
  (seção 5). Para um carro mandando dados e um agente lendo, **pedidos HTTP curtos** ganham em custo e simplicidade.
- **Desenho:** "Ao vivo" é um modo opcional que o usuário liga. O celular manda um lote a cada 2 s só com o que
  mudou; eventos urgentes (alerta, código de falha novo, queda do adaptador, frenagem forte) vão na hora. Sem
  rede, guarda pouco e manda o mais recente quando voltar. Desliga sozinho. O servidor guarda o estado atual e
  as últimas horas. Um **servidor MCP somente leitura** em `api/` deixa o agente ler esse estado com um token
  pessoal que o usuário cria e revoga em "Ajustes > Conectar agente".
- **Nenhuma ferramenta manda comando ao carro.** Não é uma regra de permissão: o servidor não tem caminho até o
  adaptador. Quem fala com o ELM327 é só o navegador do celular, e o celular só empurra dados para cima.

## 2. O ponto de partida, conferido nas fontes

| Hipótese inicial | Resultado | Fonte (lida em 20/12/2026) |
|---|---|---|
| Sem WebSocket na v1 | **Confirmado**, mas por custo e duração, não por falta de suporte: a Vercel serve WebSocket com Fluid compute, a conexão fecha no tempo máximo da função e o repasse entre instâncias precisa de um store externo | Vercel KB "Do Vercel Functions support WebSocket connections" (atualizado 16/12/2026); Functions Limits |
| Lotes de 1 a 2 s, só o que mudou, urgentes na hora | **Confirmado, 2 s como padrão**: 1 s dobra invocações e CPU sem ganho para um agente (seção 5) | Contas abaixo |
| Fila offline | **Confirmado com ajuste**: ao vivo guarda só 60 s em memória e os urgentes no IndexedDB; o histórico completo continua indo pela fila que já existe, no fim da viagem | `js/cloud.js`, `js/rec.js` |
| MCP remoto Streamable HTTP sem estado | **Confirmado.** A revisão atual da especificação (2026-07-28) já é sem sessão: um endpoint que aceita POST, resposta JSON ou SSE por pedido, sem GET e sem `Mcp-Session-Id` | modelcontextprotocol.io, Transports e Streamable HTTP, revisão 2026-07-28 |
| Somente leitura, token pessoal com hash e RLS | **Confirmado**, copiando o padrão dos links (`app.share_hash()`) | `db/001_init.sql` |
| Long-poll curto para "esperar novidade" | **Rebaixado a opcional.** Na Vercel Hobby a memória (2 GB fixos) é cobrada enquanto houver pedido aberto: um long-poll contínuo gasta ~2 GB-h por hora e vira o primeiro limite a estourar. Padrão: consulta curta com cursor; espera de até 20 s só com sessão ao vivo ativa | Vercel Functions Pricing (Provisioned Memory) |
| Neon Realtime (skill `neon:neon-realtime`) | **Descartado na v1** por dois motivos independentes: não existe na região do projeto (beta só em aws-ap-southeast-1, aws-eu-central-1, aws-us-east-1 e aws-us-east-2; o banco está em gru1/aws-sa-east-1) e recusa consultas em tabelas com RLS, que aqui é `FORCE` em todas | neon.com/docs/realtime/overview |
| LISTEN/NOTIFY do Postgres para acordar quem espera | **Não serve**: a API usa o driver HTTP do Neon (`sql.transaction`), sem conexão aberta para ouvir | `api/_lib/neon-store.js` |

Achado extra: em produção a resposta de `/api/health` traz `x-vercel-id: gru1::iad1`, ou seja, a borda está em
São Paulo mas a **função roda em Washington (iad1)**, a região padrão, enquanto o banco está em gru1. Cada ida ao
banco cruza o continente. Ver "Depende do dono" (seção 11).

## 3. Desenho

```mermaid
flowchart LR
  subgraph PHONE["Celular (navegador)"]
    ENG["engine.js: valores na hora"] --> LIVE["live.js: junta 2 s, só o que mudou"]
    EVT["drive, alerta, DTC novo, conectou/caiu"] -->|"urgente, na hora"| LIVE
    ENG --> REC["rec.js: IndexedDB a cada 5 s (já existe)"]
    REC --> OUT["cloud.js: fila outbox, viagem inteira no fim (já existe)"]
  end
  LIVE -->|"POST lote (JWT)"| API["api/ na Vercel"]
  OUT -->|"PUT pedaços (já existe)"| API
  API --> DB[("Neon gru1: live_session, live_frame, live_event, agent_token")]
  AG["Claude Code ou outro agente"] -->|"POST /api/mcp (token pessoal)"| MCP["api/_lib/mcp.js (só leitura)"]
  MCP --> DB
  VIEW["Outro aparelho do dono (só a rota, sem tela)"] -->|"GET com cursor"| API
```

Duas trilhas, de propósito:

- **Ao vivo = o agora.** Melhor esforço, baixa latência, retenção curta (48 h depois do fim da sessão).
- **Gravação = o completo.** A viagem em resolução total continua indo pela fila que já existe, com idempotência
  e reenvio. Se o sinal cair no meio da estrada, o ao vivo perde aquele trecho, a gravação não.

### 3.1 Latência de ponta a ponta

Carro → valor no app: o que o laço consegue (o simulador passa de 50 leituras/s; adaptador BLE real é mais lento).
App → servidor: até B segundos de espera do lote (B = 2 s, média 1 s) mais um pedido HTTP. Servidor → agente: até P
segundos da consulta do agente. Com B = 2 s e o agente consultando a cada 10 s, um valor comum chega ao agente em
~6 s na média; um evento urgente sai do celular em menos de 1 s e o agente o vê na próxima consulta (ou na hora,
se estiver usando a espera de até 20 s). Para um agente de IA, cuja própria resposta leva segundos, isso já é
"praticamente instantâneo"; uma tela de acompanhamento humana pode consultar a cada 2 s.

**Medido em 20/12/2026** (local, servidor `--stub`, modo demonstração, 15 amostras): do envio do quadro pelo celular
até o agente recebê-lo por `wait_for_update`, p50 1,8 s, p90 2,0 s, máximo 2,0 s. Da leitura no carro até o quadro
somam-se até 2 s do lote, então de ponta a ponta fica em cerca de 2 a 4 s. Eventos urgentes não esperam o lote.

### 3.2 O cliente (`js/live.js`)

- Liga só por ação do usuário (botão "Ao vivo"), exige login e termo aceito, e mostra um indicador fixo
  enquanto transmite.
- A cada B = 2 s (o servidor pode pedir mais devagar, campo `nextInMs` da resposta) manda o **último valor de cada
  chave que mudou** desde o lote anterior, não cada amostra. Sem mudança, manda um pulso a cada 15 s.
- **Urgentes vão na hora** (agrupados em 300 ms): evento `drive` (aceleração, frenagem, curva fortes, de
  `js/trips.js`), alerta disparado (evento `alert` de `js/alerts.js`), códigos novos (`health.fresh` em `js/health.js`), `connected`,
  `disconnected` (com `lost`), `runstart` e `runend`.
- GPS e VIN saem pela mesma regra do envio que já existe: `scrub()` de `js/cloud.js` antes de mandar, com o termo
  atual. VIN nunca vai no ao vivo, nem com termo (não serve para acompanhar a viagem).
- **Sem rede:** não acumula fila. Guarda o quadro que falhou (reenviado igual, o servidor ignora `seq` repetido), o
  estado atual e os eventos pendentes (até 1 h no `localStorage`); quando volta, manda isso, não a fila inteira. O
  trecho perdido está na gravação.
- **Desliga sozinho:** fim da viagem (`runend`), adaptador desconectado por mais de 2 min, 4 h de sessão, cota do
  dia, 10 falhas seguidas, `403`, `404` ou `503` do servidor. Ao fechar a aba, `pagehide` manda o último lote com
  `fetch(..., { keepalive: true })`.
- Aba em segundo plano: o navegador atrasa `setInterval`. O envio é disparado também pelo evento `value` (quando
  passou de B desde o último), e o laço já roda com a tela apagada (`sleep(document.hidden ? 0 : 5)`).

## 4. Contrato

A versão vigente está em `docs/api.md`. Mesmas regras gerais de lá: JSON, `Content-Type: application/json` nas escritas, `Origin` igual ao do
app quando presente (`assertSameOrigin`), erros `{"error":{"code","message"}}`, `429` com `Retry-After`.

### 4.1 Rotas do celular (JWT do login, como hoje)

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/live/sessions` | `{clientId: "trip:<t0>", carLabel?, startedAt, keys: {chave: {name, unit}}}` | `201 {session:{id, startedAt, maxEndsAt, lastSeq, includeGps}, policy:{batchMs:2000, pulseS:15, maxS:14400}}`; mesmo `clientId` devolve a sessão aberta (`200`). Abrir outra encerra a anterior: uma sessão ativa por usuário |
| `POST /api/live/sessions/:id/frames` | `{frames:[{seq, t, v:{chave: valor}, g?:[lat,lon,acc], e?:[[t, tipo, valor]]}]}` (1 a 30 quadros, até 16 KB) | `200 {ack: maiorSeq, nextInMs}`; `seq` repetido é ignorado (idempotente) |
| `POST /api/live/sessions/:id/end` | `{reason: "trip_end"|"disconnected"|"user"|"max"|"idle"}` | `200 {success:true}` |
| `GET /api/live` | | `{session|null, state:{chave:{v,t}}, events:[…últimos 50]}` (o dono, de outro aparelho) |
| `GET /api/live/sessions/:id/frames?after=<seq>` | | `{frames:[…até 200], last}` |

Tipos de evento em `e`: `acc`, `brk`, `crv` (como em `rec.js`), `alert` (`{k, kind, v}`), `dtc` (`{codes}`),
`link` (`up`/`down`/`lost`), `trip` (`start`/`end`). Sem consentimento de GPS, `g` é recusado (`422
gps_not_allowed`, como em `putChunk`); VIN em qualquer campo, `422 vin_not_allowed`.

Erros novos: `403 live_disabled` (chave geral desligada ou usuário fora da lista), `409 live_ended` (sessão já
encerrada: o cliente para), `429 live_quota` (minutos do dia acabaram, sem `Retry-After`: o cliente para).

### 4.2 Tokens pessoais (JWT do login)

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/tokens` | `{name, days: 7|30|90, includeGps?: false}` | `201 {token, info}`; o token (`elm_pat_` + 32 bytes base64url) aparece só aqui |
| `GET /api/tokens` | | `{tokens:[{id, name, includeGps, createdAt, expiresAt, lastUsedAt, revokedAt}]}` |
| `DELETE /api/tokens/:id` | | `{success:true}` (revoga) |

O servidor guarda só o SHA-256 (o token tem 256 bits aleatórios, hash lento não acrescenta nada), como nos links.
Máximo de 5 tokens ativos por conta. `includeGps` só tem efeito se o termo também permitir GPS.

### 4.3 Endpoint MCP: `POST /api/mcp`

- Transporte Streamable HTTP. Implementa a revisão **2026-07-28** (sem sessão, metadados em `_meta`, cabeçalhos
  `MCP-Protocol-Version`, `Mcp-Method` e `Mcp-Name` conferidos contra o corpo, erro `-32020 HeaderMismatch`) e
  aceita o `initialize` das revisões 2025-06-18 e 2025-11-25 **sem criar sessão**: nunca devolve
  `Mcp-Session-Id`. `GET` e `DELETE` respondem `405`. Responde sempre `application/json`; SSE só se uma
  ferramenta precisar de progresso (nenhuma na v1). A fase 4 confere qual revisão o Claude Code instalado envia,
  antes de escolher a ordem dos testes.
- **Duas eras, regras diferentes.** A conferência de `Mcp-Method`/`Mcp-Name` contra o corpo (e o `-32020`) vale
  só quando `MCP-Protocol-Version` é 2026-07-28 ou mais novo: clientes de 2025 não mandam esses cabeçalhos e
  levariam `400` em toda chamada. Na era 2025: `MCP-Protocol-Version` é opcional no POST do `initialize`;
  qualquer notificação JSON-RPC (por exemplo `notifications/initialized`) recebe `202` sem corpo, nunca
  `-32601`; `GET` com `405` também é permitido.
- **Somente leitura também no banco:** as consultas do caminho MCP rodam numa transação que começa com
  `set transaction read only`, antes dos `set_config`. Mesmo que um bug chame uma escrita, o Postgres recusa. A
  única escrita, `last_used_at` (no máximo 1 vez por minuto), vai numa transação separada.
- Autenticação: `Authorization: Bearer elm_pat_…`. Nunca na URL. `Origin` presente e diferente do app: `403` (a
  especificação exige validar `Origin`; `assertSameOrigin` já faz isso).
- `subscriptions/listen` (fluxo de notificações longo) **fica fora da v1**: seria um SSE aberto, com o custo de
  memória da seção 5 e o corte de 300 s.
- Implementação própria, sem o SDK: são 4 métodos (`initialize`, `ping`, `tools/list`, `tools/call`) sobre
  `Request`/`Response`, como o resto do `app.js`, e os testes do projeto rodam sem `npm install`.
- Configurar no Claude Code:

```bash
claude mcp add --transport http elm327 https://elm327-pi.vercel.app/api/mcp \
  --header "Authorization: Bearer elm_pat_..."
```

Ferramentas (todas com `annotations.readOnlyHint: true`; saída em `structuredContent` e um resumo em texto):

| Ferramenta | Entrada | Devolve |
|---|---|---|
| `get_live_status` | | Se há sessão ao vivo, carro, início, idade do último dado, estado atual (nome, unidade, valor, idade de cada sensor), alertas ativos, últimos 20 eventos |
| `get_live_series` | `{keys: [≤ 8], lastSeconds ≤ 900}` | Pontos das chaves pedidas, dos quadros guardados |
| `wait_for_update` | `{afterSeq, timeoutS ≤ 20, urgentOnly?}` | Quadros e eventos novos, ou `{timeout:true}`. Sem sessão ativa responde na hora `{live:false, retryAfterS: 600}` |
| `list_live_sessions` | `{limit ≤ 20}` | Sessões recentes (início, fim, motivo, carro) |
| `list_items` | `{kind?, limit ≤ 50}` | Viagens, logs e relatórios enviados (só metadados) |
| `get_trip_summary` | `{itemId}` | Resumo da viagem (km, litros, médias, eventos) **se** o item tiver `summary`; não lê os pedaços (20 MB de saída do banco por chamada estourariam a transferência) |

O texto que veio do usuário ou do adaptador (nome do carro, título, linhas de log) sai marcado como dado
(`"source": "user"`), nunca misturado às instruções da resposta. Nenhuma ferramenta escreve, apaga ou envia
comando.

**Como ficou a fase 4** (diferenças para o texto acima):

- Limite de tokens ativos: `409 token_limit` (não `422 token_quota`).
- O portão da seção 5.1 vale também aqui: criar token e `tools/call` exigem `LIVE_ENABLED=1` e a conta em
  `LIVE_ALLOWED_USERS` (`403 live_disabled`).
- Só `tools/call` consulta o banco; `initialize`, `server/discover`, `tools/list` e `ping` conferem só o formato do
  token. Assim conectar o agente não acorda o Neon; um token revogado só leva `401` na primeira ferramenta.
- Sem sessão ativa, `get_live_status` e `wait_for_update` respondem `retryAfterS: 1800` e, por 60 s, repetem a
  resposta da memória, sem banco (no lugar do `429` da seção 5).
- `wait_for_update` recebe e devolve um cursor `{sessionId, afterSeq, afterEventId}`, para não perder eventos.
- `get_trip_summary` devolve metadados e a sessão ao vivo da mesma viagem, com `summary: null`: a coluna
  `app.item.summary` (opcional, fase 5) não existe.

## 5. Contas: o que cabe no plano grátis

Limites conferidos em 20/12/2026: Vercel Hobby (1 milhão de invocações/mês, 4 h de Active CPU, 360 GB-h de
Provisioned Memory, memória fixa de 2 GB por instância, função de no máximo 300 s, 10 GB de Fast Origin Transfer,
cron no máximo uma vez por dia) e Neon Free (100 CU-h por projeto/mês, 1 GB de armazenamento por projeto, 5 GB de
saída por mês, suspensão após 5 min parado sem como desligar, compute mínimo 0,25 CU).

Variáveis: **B** = intervalo do lote do celular (s); **P** = intervalo de consulta do agente (s); **w** = tempo de
um pedido aberto (s). Estimativas marcadas com (est.) se conferem no painel da Vercel e do Neon na fase 6.

Por hora de viagem ao vivo, com um agente acompanhando:

| Recurso | Fórmula | B = 2 s, P = 10 s | B = 1 s, P = 5 s | Teto do plano | Horas ao vivo/mês |
|---|---|---|---|---|---|
| Invocações | 3600/B + 3600/P + ~30 urgentes | 2.190 | 4.350 | 1.000.000 | ~456 / ~230 |
| Active CPU (est. 12 ms/pedido) | invocações × 12 ms | 26 s | 52 s | 14.400 s | ~550 / ~275 |
| Memória, pedidos curtos (est. w = 0,2 s em iad1, 0,05 s em gru1) | invocações × w × 2 GB | 0,24 GB-h | 0,48 GB-h | 360 GB-h | ~1.500 / ~750 |
| Memória, **long-poll contínuo** | ~1 instância aberta a hora toda × 2 GB | +2 GB-h | +2 GB-h | 360 GB-h | **~160** |
| Neon compute (suposição: CU-h = tamanho × horas acordado, mín. = máx. = 0,25 CU) | 0,25 × (1 h + 5 min de cauda) | 0,27 CU-h | 0,27 CU-h | 100 CU-h | ~370 |
| Escritas no banco | 1 transação por lote (`rate_hit` + termo + sessão + quadro + estado; critério da fase 2) | 1.800 | 3.600 | sem teto próprio | entra no compute |
| Armazenamento (est. ~0,6 KB/quadro com índice) | 3600/B × 0,6 KB | ~1,1 MB | ~2,2 MB | 1 GB projeto; 48 h de retenção | não limita |
| Saída do Neon | ~2 KB por consulta do agente | ~0,7 MB | ~1,4 MB | 5 GB | ~7.000 / ~3.500 |
| Fast Origin Transfer | ~1 KB por lote + ~3 KB por consulta | ~3 MB | ~6 MB | 10 GB | ~3.300 / ~1.600 |

**O que estoura primeiro:**

1. Se o agente ficar em **long-poll o tempo todo**: a memória da Vercel, com ~160 h/mês. Por isso a espera é
   opcional, curta (≤ 20 s) e só existe com sessão ativa.
2. No padrão (B = 2 s, consulta curta a cada 10 s): o **compute do Neon** (~370 h, e ele também é gasto pelo resto
   do app), logo seguido das **invocações** (~456 h). Se o autoscaling subir até 2 CU, o Neon cai para ~50 h: o
   máximo precisa ficar em 0,25 CU (seção 11).
3. Com B = 1 s e P = 5 s: invocações (~230 h) e CPU (~275 h).

**O custo escondido: agente consultando sem viagem.** Cada consulta com o banco parado o acorda por 5 min
(~0,02 CU-h). 100 CU-h dão ~4.800 despertares no mês, ~160 por dia, já contando nada de viagem. Um agente
verificando a cada 10 min o dia inteiro deixa o banco acordado metade do tempo (~90 CU-h/mês) e derruba a nuvem
inteira. Defesas na v1: `wait_for_update` e `get_live_status` sem sessão respondem `retryAfterS: 1800` e a
descrição das ferramentas diz ao agente para não consultar sem viagem; a função guarda em memória, por 60 s, o
resultado "token válido, sem sessão ativa" (revogação vale em até 60 s) e responde `429` a mais de 1 consulta por
minuto por token sem sessão, sem tocar o banco.

**Limite aceito:** essas defesas seguram rajadas, não um agente que insiste a cada 10 min. Cada chamada chega
depois do cache de 60 s, precisa conferir o hash do token no banco e o acorda. Pior caso: ~90 CU-h/mês por
agente mal comportado; respeitando o `retryAfterS` de 30 min, ~30 CU-h/mês. Na v1 isso é aceito porque só o
dono tem token (5 no máximo) e há a chave `LIVE_ENABLED`. Saída para depois, se precisar: token assinado (HMAC
com segredo do servidor, `elm_pat_<id>.<assinatura>`), conferido sem banco, mais um sinal "usuário X está ao
vivo" fora do Postgres. O Vercel Global Config caberia nas leituras (50 mil/mês), mas as 250 escritas/mês do
Hobby dariam só ~125 sessões (início e fim), por isso não foi escolhido.

**Uso esperado do dono:** 2 h de estrada por dia ≈ 60 h/mês, ~16% do recurso mais apertado no padrão.

### 5.1 Estourar derruba tudo, não só o ao vivo

Na Vercel Hobby, passar do limite pausa o time: o site inteiro responde `503 DEPLOYMENT_PAUSED`, inclusive os
arquivos estáticos, e não volta sozinho. No Neon, passar das CU-h suspende o compute até o próximo ciclo: some a
conta opcional inteira. Por isso o servidor impõe orçamento, não o cliente:

- `LIVE_ENABLED=0` desliga tudo na hora (`403 live_disabled`), sem deploy de código.
- `LIVE_ALLOWED_USERS` (lista de `user_id`): na v1 só o dono transmite. Login é aberto a qualquer e-mail.
- Por usuário: 240 min de transmissão por dia (`429 live_quota`), sessão de no máximo 4 h, 40 lotes por minuto
  num balde próprio (`l:<sub>`, separado do `w:<sub>` de 60/min que o envio de pedaços já usa até 50).
- Global: 600 min de transmissão por dia somando todos (≈ 300 h/mês, abaixo do compute do Neon).
- Servidor: sessão sem quadro há 120 s conta como encerrada (`idle`) na próxima leitura; não precisa de cron.
- Agente: 30 chamadas por minuto por token; no máximo 2 esperas abertas por token (contagem em memória, melhor
  esforço).

## 6. Migration (`db/002_live_mcp.sql`)

Idempotente como a 001, aplicada pela conexão direta como dono. O arquivo é a fonte; abaixo, o esboço do desenho:

```sql
create table if not exists app.live_session (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null references app.account (user_id) on delete cascade,
  client_id   text not null check (length(client_id) between 1 and 128),
  car_label   text check (length(car_label) <= 60),
  keys        jsonb not null default '{}',              -- nome e unidade de cada chave, mandados no início
  include_gps boolean not null default false,           -- termo no momento em que a sessão abriu
  started_at  timestamptz not null default now(),
  last_at     timestamptz not null default now(),
  ended_at    timestamptz,
  end_reason  text check (end_reason in ('trip_end','disconnected','user','max','idle','quota','server')),
  last_seq    int not null default -1,
  state       jsonb not null default '{}',              -- último valor de cada chave (HOT update a cada lote)
  constraint live_session_client_uniq unique (user_id, client_id)
);
-- Uma sessão aberta por usuário
create unique index if not exists live_session_open_idx on app.live_session (user_id) where ended_at is null;

create table if not exists app.live_frame (
  session_id uuid not null references app.live_session (id) on delete cascade,
  seq        int not null check (seq between 0 and 100000),
  t          timestamptz not null,
  body       jsonb not null check (octet_length(body::text) <= 16384),
  primary key (session_id, seq)
);

create table if not exists app.live_event (
  id         bigint generated always as identity primary key,
  session_id uuid not null references app.live_session (id) on delete cascade,
  t          timestamptz not null,
  kind       text not null check (kind in ('acc','brk','crv','alert','dtc','link','trip')),
  body       jsonb not null check (octet_length(body::text) <= 2048)
);
create index if not exists live_event_session_idx on app.live_event (session_id, id);

create table if not exists app.live_usage (             -- minutos por dia, por usuário e global ('*')
  day     date not null,
  user_id text not null,
  minutes int  not null default 0,
  primary key (day, user_id)
);

create table if not exists app.agent_token (
  token_hash   bytea primary key check (length(token_hash) = 32),
  id           uuid not null unique default gen_random_uuid(),
  user_id      text not null references app.account (user_id) on delete cascade,
  name         text not null check (length(name) between 1 and 60),
  include_gps  boolean not null default false,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  last_used_at timestamptz,                             -- atualizado no máximo 1 vez por minuto
  constraint agent_token_max_90_days check (expires_at <= created_at + interval '90 days')
);

-- Contexto do token, como app.share_hash()
create or replace function app.token_hash() returns bytea language sql stable
as $$ select decode(nullif(current_setting('app.token_hash', true), ''), 'hex') $$;
```

RLS (`enable` + `force` em todas, como na 001):

- `live_session`, `live_frame`, `live_event`: dono faz tudo (`user_id = app.uid()`, os filhos por `exists` na
  sessão). Sem caminho por link público.
- `agent_token`: dono lê, cria e revoga (`update (revoked_at, last_used_at)`); com `app.token_hash()` definido, só
  `select` da própria linha válida (`revoked_at is null and expires_at > now()`).
- `live_usage`: só contadores opacos, `app_rw` lê e escreve (como `rate_limit`).
- Token numa transação só, sem segunda ida ao banco: `set_config('app.token_hash', $hash, true)`, depois
  `set_config('app.user_id', coalesce((select user_id from app.agent_token where token_hash = app.token_hash()
  and revoked_at is null and expires_at > now()), ''), true)`, e as consultas seguem como o dono. Token inválido
  deixa `app.uid()` nulo e nada aparece.
- `purge_stale()` ganha: sessões, com quadros e eventos, 48 h depois do fim da sessão, `live_usage` após 2 dias,
  tokens vencidos ou revogados após 30 dias. Continua no cron diário que já existe (Hobby só permite cron diário),
  então na prática o apagamento pode levar até um dia a mais.
- Os quadros **não** usam `app.chunk`: `maxSeq` 1999 acabaria em ~66 min com B = 2 s, e o gatilho
  `chunk_before_write` trava a linha da conta e soma todos os itens a cada escrita.
- Ao vivo não entra na cota de 100 MB da conta: o teto é o de minutos por dia mais a retenção de 48 h (pior caso
  ~18 MB por usuário).
- Opcional na fase 5: `app.item.summary jsonb` (≤ 8 KB) para `get_trip_summary`, preenchido pelo cliente ao enviar
  uma viagem.

## 7. Segurança e privacidade

- **Sem caminho de comando**: o servidor não fala com o adaptador; nenhuma rota ou ferramenta grava algo que o
  celular execute. O campo de comando manual da tela de log continua só local.
- **GPS**: só sai do celular com o termo permitindo; só sai para o agente se o termo da sessão **e** o token
  permitirem (`include_gps`, padrão falso, como `hideGps` dos links). **VIN**: nunca no ao vivo.
- **Token**: 256 bits, prefixo `elm_pat_` (facilita achar vazamento em varredura de segredos), só o hash no banco,
  validade de 7, 30 ou 90 dias, revogação na tela, máximo de 5, nunca em URL nem em log. `console.error` continua
  sem corpo, token, VIN ou GPS.
- **Origem**: `assertSameOrigin` nas escritas e no MCP (clientes de agente não mandam `Origin`; navegador de outro
  site manda e leva `403`). CSP do app não muda (`connect-src 'self'`).
- **Injeção de prompt**: texto livre do usuário e respostas cruas do adaptador saem como campos de dado; a
  descrição das ferramentas avisa que esses campos não são instruções.
- **LGPD**: transmitir ao vivo e dar acesso a um agente é tratamento novo. `privacidade.html` e o termo precisam
  dizer isso antes da fase 3 ir ao ar (seção 11).
- Revisão de segurança (`/security-review`) obrigatória antes do push das fases 1, 2 e 4.

## 8. Alternativas descartadas

| Alternativa | Por que não agora |
|---|---|
| WebSocket na Vercel | Cai aos 300 s no Hobby; repasse entre instâncias pede Redis; 2 GB-h por hora de conexão aberta |
| SSE para o agente (`subscriptions/listen` do MCP) | Mesmo custo de memória e mesmo corte de 300 s; o cliente precisaria reabrir a cada 5 min |
| Neon Realtime | Fora da região gru1 e sem suporte a RLS no beta; reavaliar no GA |
| Cloudflare Durable Objects ou Supabase Realtime | Segundo provedor, segunda conta, segundo modelo de autorização para um uso de uma pessoa |
| Mandar cada amostra (50/s) | 180 mil linhas por hora; o agente não precisa disso e a gravação completa já sobe no fim |
| Reaproveitar `app.chunk` | Teto de `seq`, gatilho caro por escrita, cota da conta |
| OAuth já na v1 | O Claude Code aceita cabeçalho fixo; OAuth (o Neon Auth tem servidor OAuth para MCP) fica para quando o dono quiser conectar pelo claude.ai |

## 9. Fases, arquivos por agente e critério de pronto

Cada fase numa branch e worktree própria; os arquivos não se cruzam entre fases que rodam juntas.

**Situação em 20/12/2026:** fases 1 a 5 feitas no código (branch `feat/ao-vivo`); a migration foi testada num Postgres local (001 + 002, aplicada duas vezes, RLS com `app_rw`), não num branch do Neon. Revisão de segurança feita; conferência visual em 360 e 1440 px e aprovação dos textos pelo dono continuam pendentes. Fase 6 parcial: só a latência foi
medida, em ambiente local (seção 3.1); invocações, CPU, memória e CU-h seguem como estimativas. Falta a entrada em
produção: aplicar a migration e definir `LIVE_ENABLED` e `LIVE_ALLOWED_USERS`.

| Fase | Modelo | Arquivos (só estes) | Pronto quando |
|---|---|---|---|
| 1. Banco | opus | `db/002_live_mcp.sql`, `db/README.md`, `api/_lib/store.js` (memória), `api/_lib/neon-store.js`, `api/_lib/limits.js`, `test/api/live-store.test.js` | Migration roda duas vezes sem erro num branch do Neon; RLS testada com `app_rw` (outro usuário não vê, token revogado não vê); store em memória e Neon passam os mesmos testes; `node --test` verde |
| 2. Rotas ao vivo e autenticação | sonnet | `api/_lib/live.js` (novo), `api/_lib/app.js` (rotas e a troca do `requireUser`: balde de limite por rota e um ponto de entrada para o token pessoal que a fase 4 usa), `api/_lib/validate.js`, `test/api/live.test.js`, `docs/api.md` | Contrato da seção 4.1 coberto por teste: idempotência de `seq`, uma sessão por usuário, `gps_not_allowed`, `vin_not_allowed`, `live_quota`, `live_disabled`, balde `l:` separado do `w:`; **um único `sql.transaction` por lote** (limite, termo, dono da sessão e gravação juntos; o `putChunk` de hoje faz 4 a 5 idas ao banco, ~0,5 s a partir de iad1) |
| 3. Cliente | sonnet | `js/live.js` (novo), `js/alerts.js` (só o `dispatchEvent`), `index.html` (script e botão), `app.css`, `sw.js` (`FILES`) | No simulador: liga, manda a cada 2 s só o que mudou, urgente em < 1 s, para no `runend`, sobrevive a modo avião sem reenviar a fila inteira; conferido em 360 px e 1440 px pelas regras de `docs/design-system.md` |
| 4. MCP e tokens | sonnet, revisão opus | `api/_lib/mcp.js` (novo), `api/_lib/tokens.js` (novo), `api/_lib/app.js` (só registrar), `js/account.js` (tela de tokens), `test/api/mcp.test.js` | `claude mcp add` conecta e lista 6 ferramentas; cliente da era 2025 completa `initialize` → `notifications/initialized` (202) → `tools/list`; cliente 2026-07-28 com cabeçalho divergente leva `-32020`; `GET` 405; escrita no caminho MCP recusada pelo banco (transação read only); token revogado para em ≤ 60 s; GPS ausente sem `include_gps`; revisão de segurança sem achado aberto |
| 5. Textos | haiku | `privacidade.html`, `docs/textos-nuvem.md`, README EN e PT (tirar "PLANEJADO" do que entrou) | Textos aprovados pelo dono antes do deploy |
| 6. Medir | sonnet | nenhum código; registro em `docs/ao-vivo-mcp.md` seção 5 | 1 h de simulador ao vivo em preview com um agente: invocações, CPU, memória e CU-h medidos substituem as estimativas |

Paralelismo: 1 primeiro (contrato do store). Depois 2 e 3 em paralelo (3 testa contra `scripts/dev.mjs --stub`
seguindo o contrato da seção 4.1). A fase 2 é dona da troca do `requireUser` em `app.js` (balde por rota e ponto de
entrada do token); a 4 começa **depois** que a 2 entrar, para não mexerem as duas na autenticação ao mesmo tempo.
5 junto com 3. 6 no fim.

## 10. Fora da v1

Tela "Acompanhar" para outra pessoa (link temporário como os de compartilhamento), `subscriptions/listen`, OAuth
para conectores do claude.ai, resumo automático da viagem pelo servidor, Neon Realtime quando chegar a gru1 e
aceitar RLS.

## 11. Depende do dono

Situação na branch: o item 1 está no `vercel.json` (`"regions": ["gru1"]`, vale a partir do próximo deploy) e o item 5
foi decidido (termo na versão 2). Os itens 2, 3 e 4 continuam pendentes.

1. **Região da função**: hoje roda em iad1 com o banco em gru1. Pôr `"regions": ["gru1"]` no `vercel.json` corta
   ~120 ms por ida ao banco e reduz a memória gasta por pedido. Muda todas as rotas da API.
2. **Compute do Neon**: no console, fixar o autoscaling em 0,25 CU (mín. e máx.). Sem isso a conta do Neon da seção
   5 não vale.
3. **Quem transmite**: confirmar que na v1 só o próprio `user_id` entra em `LIVE_ALLOWED_USERS`.
4. **Aplicar `db/002_live_mcp.sql` em produção** depois do teste num branch do Neon.
5. **Texto de privacidade e termo**: decidir se o ao vivo e o acesso por agente entram no termo atual (versão 1)
   ou se sobe a versão do termo (`CONSENT_VERSION = 2`, todos aceitam de novo).
6. **OAuth depois**: só se quiser conectar pelo claude.ai ou Claude Desktop sem colar token.

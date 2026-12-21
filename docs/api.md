# API da nuvem (contrato HTTP)

Opcional: sem a API (github.io, `python3 -m http.server`) o app continua igual. Mesma origem do front, sem CORS.

## Rodar localmente

```bash
node scripts/dev.mjs --stub   # http://localhost:3000, qualquer e-mail, código 000000
node scripts/dev.mjs          # sem login (health responde 503)
node --test                   # testes, sem npm install
```

`PORT` troca a porta. Os dados do stub ficam em memória e somem ao reiniciar.

O stub só liga com `AUTH_MODE=stub` **e** host `localhost`/`127.0.0.1` **e** sem `DATABASE_URL` **e** sem sinal de deploy
(`VERCEL_ENV` diferente de `development`, `VERCEL` sem ele, `NODE_ENV=production`, Lambda). Fora disso, login e dados
respondem `503 auth_unavailable`.

**Produção (`AUTH_MODE=neon`):** login pelo Neon Auth (repasse em `api/_lib/neon-auth.js`) e dados no Neon
(`api/_lib/neon-store.js`, role `app_rw`). Só liga com todas as variáveis do `.env.example`; faltando uma, ou se
`DATABASE_URL_APP` usar o mesmo usuário da `DATABASE_URL` (o dono), tudo responde `503`. Provisionar: `docs/fase0.md`.

## Regras gerais

- Corpo e resposta em JSON. Toda resposta leva `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `nosniff`.
- `POST`, `PUT` e `DELETE` exigem `Content-Type: application/json` (também sem corpo). Se houver `Origin`, tem de ser o do app.
- Rotas de dados exigem `Authorization: Bearer <jwt>`. O dono vem do `sub` do token, nunca do corpo. Recurso de outro usuário responde 404.
- Erro: `{"error":{"code":"...","message":"texto em pt-BR"}}`. `429` traz `Retry-After` (segundos).
- Datas em ISO 8601.

## Saúde

`GET /api/health` → `200 {"ok":true,"auth":"stub","store":"memory"}` (local), `200 {"ok":true,"auth":"neon","store":"neon"}`
(produção) ou `503 {"ok":false,"auth":"off","store":"none"}`.
O cliente só mostra a interface da nuvem com `200` e `ok: true`.

## Login (código por e-mail)

Caminhos iguais aos do Better Auth / Neon Auth, para o repasse real entrar no lugar do stub.

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/auth/email-otp/send-verification-otp` | `{email, type:"sign-in"}` | `{success:true}`, igual para qualquer e-mail |
| `POST /api/auth/sign-in/email-otp` | `{email, otp}` | `{user:{id,email}}` + cookie de sessão |
| `GET /api/auth/token` | (cookie) | `{token, expiresAt}` ou 401 |
| `GET /api/auth/get-session` | (cookie) | `{user, session:{expiresAt}}` ou `null` |
| `POST /api/auth/sign-out` | `{}` | `{success:true}` e apaga o cookie |

Cookie `HttpOnly; SameSite=Lax; Path=/api` (`Secure` em HTTPS), 7 dias. O JWT (EdDSA) dura 15 min: guarde só em
memória e, ao receber 401, peça outro em `/api/auth/token`. Se esse também der 401, pedir login.

Reenvio após 30 s por e-mail e 20 pedidos de login por minuto por IP (contados aqui, nos dois modos). No stub o código
vale 10 min e aceita 5 tentativas; em produção validade e tentativas são as do Neon Auth (conferir na Fase 0).
Erros: `invalid_email`, `invalid_otp`, `otp_expired`, `invalid_request` (400), `too_many_attempts`, `rate_limited` (429),
`auth_upstream` (502: Neon Auth ou JWKS fora do ar; tentar de novo com recuo).

Em produção o servidor chama `NEON_AUTH_BASE_URL` com a origem do app e o IP do cliente, e guarda os cookies de sessão
do Neon Auth dentro do `elm_session` (o token de lá nunca vai no corpo). Se o Neon Auth renovar ou encerrar a sessão,
`get-session` e `token` devolvem o `elm_session` novo ou apagado. O JWT é conferido pelo JWKS (EdDSA, emissor =
origem de `NEON_AUTH_BASE_URL`).

### E-mail do código (webhook do Neon Auth)

`POST /api/webhooks/neon-auth` recebe o evento `send.otp` do Neon Auth e manda o código pelo Brevo, com o template
de `api/_lib/otp-email.js` (HTML e texto puro, pt-BR, sem imagem nem nada externo). Não é chamada pelo app, só
pelo Neon. Fica fora do roteador principal (`instance.js`), porque precisa do corpo cru e não depende do banco.

| Situação | Resposta |
|---|---|
| Falta `BREVO_API_KEY`, `MAIL_FROM_EMAIL` ou JWKS em https | `503 webhook_unavailable` |
| Sem cabeçalhos `Neon-Better-Auth-*`, assinatura errada, kid desconhecido, timestamp com mais de 5 min (ou mais de 1 min no futuro) | `401 invalid_signature` |
| Assinado, mas id/tipo do cabeçalho diferente do corpo, sem e-mail ou código válido | `400 invalid_event` |
| Corpo acima de 64 KB | `413` |
| Outro evento, ou código por SMS | `200 {ignored:true}` |
| Mesmo `Neon-Better-Auth-Event-Id` já entregue | `200 {duplicate:true}` |
| JWKS ou Brevo fora do ar, lento (3 s) ou recusando | `502 delivery_failed` (o Neon repete) |
| Entregue ao Brevo | `200 {success:true}` |

Assinatura: JWS destacado EdDSA (`header..assinatura`), chave pelo `Neon-Better-Auth-Signature-Kid` no JWKS
(`NEON_AUTH_WEBHOOK_JWKS_URL` ou, sem ela, `NEON_AUTH_JWKS_URL`), entrada assinada
`header + "." + b64url(timestamp + "." + b64url(corpo cru))`, conforme https://neon.com/docs/auth/guides/webhooks.
A idempotência é por instância (memória): se uma repetição cair em outra instância, sai um segundo e-mail com o mesmo
código, o que não abre nada. O log nunca leva código, e-mail, IP nem user agent; leva o status do Brevo e o event id.

## Consentimento

| Rota | Corpo | Resposta |
|---|---|---|
| `GET /api/consent` | | `{consent: null ou {vin,gps,version,acceptedAt}, currentVersion: 2}` |
| `PUT /api/consent` | `{vin: bool, gps: bool, version: 2}` | `{consent}` |

Sem consentimento na versão atual, criar item ou enviar pedaço dá `403 consent_required`. Versão errada: `400 consent_version`.
VIN e GPS começam desmarcados na tela. Desmarcar depois vale para os próximos envios; o que já subiu o usuário apaga.

## Itens e pedaços

Item: `{id, clientId, kind: "log"|"trip"|"report", title, carLabel, vin, startedAt, bytes, createdAt}`.

| Rota | Corpo | Resposta |
|---|---|---|
| `GET /api/items` | | `{items, usage:{items,bytes}, limits}` (mais novos primeiro) |
| `POST /api/items` | `{clientId, kind, title, carLabel?, vin?, startedAt?}` | `201 {item}`; `200 {item}` existente se o `clientId` repetir (não atualiza) |
| `GET /api/items/:id` | | `{item, chunks:[{seq,bytes}]}` |
| `DELETE /api/items/:id` | | `{success:true}`; apaga pedaços e links |
| `PUT /api/items/:id/chunks/:seq` | o próprio conteúdo (objeto ou lista) | `{seq, bytes}`; repetir o `seq` substitui |
| `GET /api/items/:id/chunks/:seq` | | `{seq, body}` |

`clientId`: 1 a 100 caracteres `[A-Za-z0-9_:.-]`. `title`: até 120. `carLabel`: até 60. `vin`: 17 caracteres, só com consentimento.

Formato do pedaço: viagem `{"s":[[t,chave,valor],...]}` (como em `js/rec.js`); log `{"linhas":[...]}`; relatório: o JSON do `pack()`.

**O `seq` da nuvem não é o do IndexedDB.** A gravação local fecha um pedaço a cada 5 s: junte vários antes de enviar
(até 500 KB), senão uma hora de viagem vira 720 envios contra um limite de 60 por minuto. O `seq` enviado precisa ser
estável no reenvio.

### Privacidade no envio

Sem consentimento de GPS, o servidor recusa (`422 gps_not_allowed`) pedaço com `g:pos` ou chaves `lat`, `lon`, `lng`,
`latitude`, `longitude`. Sem consentimento de VIN, recusa (`422 vin_not_allowed`) `vin` no item, VIN no título ou nome
do carro, chaves `vin`/`chassi` preenchidas, texto com cara de VIN e linha de log com a resposta crua `49 02`.

É rede de segurança, não garantia: **o cliente retira esses dados antes de colocar na fila**. VIN escrito só em
hexadecimal de outras formas, ou coordenadas em texto livre, passam.

## Links de compartilhamento

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/items/:id/shares` | `{days: 1|7|30, hideGps?: true, hideVin?: true}` | `201 {token, share}` |
| `GET /api/shares` | | `{shares:[{id,itemId,hideGps,hideVin,expiresAt,revokedAt,createdAt,views}]}` |
| `DELETE /api/shares/:id` | | `{success:true}` (revoga) |
| `POST /api/share/open` (público) | `{token}` | `{item:{kind,title,carLabel,vin,startedAt,createdAt,bytes}, chunks, expiresAt}` |
| `POST /api/share/open` (público) | `{token, seq}` | `{seq, body}` |

O `token` (32 bytes, base64url) aparece só na criação; o servidor guarda o SHA-256, que é o `id` do link.
Use `share.html#t=<token>`. Inexistente, vencido, revogado ou item apagado: o mesmo `404`. Limite de 120 pedidos por
minuto por IP (abrir e cada pedaço contam); no `429`, esperar o `Retry-After`. `views` conta só a abertura sem `seq`.
GPS e VIN escondidos são removidos pelo servidor na resposta. O conteúdo é de quem enviou: renderizar com `esc()`.

## Conta

| Rota | Corpo | Resposta |
|---|---|---|
| `GET /api/account` | | `{user, usage, limits, consent}` |
| `GET /api/account/export` | | `{exportedAt, user, consent, items:[{...,chunks:[{seq,bytes}]}], shares, liveSessions, agentTokens}` |
| `DELETE /api/account` | `{"confirm":"APAGAR"}` | `{success:true}`; apaga dados, links e sessão; `409 ai_subscription_active` se há assinatura paga ativa (cancelar antes) |

"Baixar meus dados" é o `export` mais um `GET` por pedaço (a resposta de uma Function tem teto de tamanho).
Um JWT já emitido segue válido até vencer (15 min), mas os dados já não existem.

Em produção, apagar a conta apaga tudo em `app.*` (cascata) e encerra a sessão no Neon Auth. O usuário (e-mail) no
Neon Auth só é apagado com `NEON_AUTH_DELETE_USER=1`, depois de a Fase 0 confirmar que o Managed Auth aceita
`POST /delete-user`; até lá, a remoção é manual (`docs/fase0.md`).

## Ao vivo

Desligado por padrão e falha fechado: só transmite quem está em `LIVE_ALLOWED_USERS` (`user_id` separados por vírgula)
com `LIVE_ENABLED=1`. Para os demais, **todas** as rotas abaixo respondem `403 live_disabled`. Todas pedem o JWT do
login (token pessoal não vale). Desenho em [ao-vivo-mcp.md](ao-vivo-mcp.md).

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/live/sessions` | `{clientId, carLabel?, keys?: {chave:{name, unit?}}}` | `201 {session:{id,startedAt,maxEndsAt,lastSeq,includeGps}, policy:{batchMs:2000, pulseS:15, maxS:14400}}`; `200` se o `clientId` já está aberto (continue do `lastSeq + 1`) |
| `POST /api/live/sessions/:id/frames` | `{frames:[{seq, t, v?, g?:[lat,lon,acc], e?:[[t,tipo,valor]]}]}` | `{ack, nextInMs}` |
| `POST /api/live/sessions/:id/end` | `{reason:"trip_end"/"disconnected"/"user"/"max"/"idle"}` | `{success:true}` (também se já encerrada) |
| `GET /api/live` | | `{session ou null, state:{chave:{v,t}}, events:[últimos 50]}` |
| `GET /api/live/sessions/:id/frames?after=<seq>` | | `{frames:[até 200], last}` |

- Abrir pede o termo na versão atual e encerra a sessão anterior (uma por usuário). `startedAt` é o relógio do servidor.
- 1 a 30 quadros e 16 KB por lote. `seq` de 0 a 100.000; repetido é ignorado. `t` em epoch ms.
- `v`: número, texto de até 60 caracteres ou `null`; aceita chaves fora de `keys`. `g` só com o termo permitindo GPS
  quando a sessão abriu e agora; posição em `v` ou `e` é recusada. VIN nunca, nem com termo.
- `e` (até 50 por quadro): `link` `up`/`down`/`lost`; `trip` `start`/`end`; `alert` `{k,kind,v}`; `dtc` `{codes}`;
  `acc`, `brk`, `crv` número.
- A sessão termina sozinha após 120 s sem lote ou 4 h. O estado guarda até 200 chaves (as novas param de entrar).
- Limites: 40 lotes por minuto (balde próprio; `429 rate_limited` com `Retry-After`), 20 aberturas e encerramentos por
  minuto, 240 minutos por dia por usuário e 600 no total (`429 live_quota`, sem `Retry-After`: o cliente para).
- Retenção (cron diário, então pode passar até um dia do prazo): sessões, leituras e eventos, 48 h depois do fim.

Erros próprios: `403 live_disabled`, `403 consent_required`, `404 not_found` (sessão de outro usuário),
`409 live_ended`, `422 gps_not_allowed`, `422 vin_not_allowed`, `429 live_quota`.

## Mecânico IA

Login JWT como as demais rotas. O botão só existe para quem está liberado: e-mail verificado em `AI_ALLOWED_EMAILS`
ou id em `AI_ALLOWED_USERS` (separados por vírgula; lista ausente ou malformada não libera ninguém). Quem é liberado usa
a assinatura (chave do servidor) ou a própria chave (BYOK, direto no aparelho). A IA paga vem desligada: liga só com
`AI_ENABLED=1` e `GEMINI_API_KEY`.

| Rota | Corpo | Resposta |
|---|---|---|
| `GET /api/ai` | | não liberado: `{allowed:false}`; liberado: `{allowed, enabled, userId, plan, active, termsVersion, termsAccepted, questionsLeft, dayLeft, offers, portalUrl}` |
| `PUT /api/ai/terms` | `{version}` (hoje 2) | `{success:true}` |
| `POST /api/ai/ask` | `{question ≤ 1000, conversationId?: uuid ou null, snapshot?: objeto ≤ 24 KB}` | `{answer, truncated, questionsLeft, conversationId, saved}` |
| `GET /api/ai/conversations` | | `{conversations:[{id,title,createdAt,updatedAt,questions}]}` |
| `GET /api/ai/conversations/:id` | | `{conversation:{id,title,createdAt,updatedAt,snapshot,messages:[{role,text,at}]}}` |
| `DELETE /api/ai/conversations/:id` | | `{success:true}` |
| `DELETE /api/ai/conversations` | `{confirm:"APAGAR"}` | `{deleted}` |

Com `enabled:false` o `GET` não traz `termsAccepted`, `questionsLeft` nem `dayLeft` (`plan:null`, `active:false`).

`offers`: `[{id:"monthly"|"semiannual"|"annual", months:1|6|12, perMonth, total, savePct, url}]`, valores como
`"19,90"`; `url` é `null` sem link configurado. `portalUrl` também pode ser `null`.

`snapshot` é obrigatório sem `conversationId` e ignorado com ele (vale o guardado). Só as 6 últimas mensagens guardadas
voltam ao modelo. Cada conversa vai até 10 perguntas; ficam as 50 mais recentes; a resposta é cortada em 8.000
caracteres (`truncated`). Se guardar falhar, a resposta vem com `saved:false`. Ler e apagar conversas não exige plano
ativo, e `GET /api/account/export` traz `aiConversations` (metadados).

Erros: `403 ai_not_allowed` (fora da lista, em todas as rotas menos o `GET /api/ai`), `403 ai_disabled`,
`402 ai_no_plan`, `403 ai_terms`, `404 ai_conversation_not_found`, `409 ai_conversation_full`, `409 ai_busy`,
`429 ai_quota`, `429 rate_limited` (3 perguntas por minuto), `503 ai_global`, `502 ai_upstream` (a pergunta volta),
`504 ai_timeout` (a pergunta é cobrada).

VIN e GPS são retirados no servidor da pergunta, do retrato e da resposta, antes de ir ao provedor e de guardar.

| Variável | Padrão | O que faz |
|---|---|---|
| `AI_ALLOWED_EMAILS`, `AI_ALLOWED_USERS` | ninguém | quem vê o Mecânico IA |
| `AI_ENABLED` | desligado | chave geral da IA paga |
| `GEMINI_API_KEY` | | chave do dono, de um projeto com cobrança ativa |
| `AI_MODEL` | `gemini-3.8-flash` | outro modelo exige os dois preços |
| `AI_EFFORT` | `low` | `low`, `medium` ou `high` |
| `AI_PRICE_IN_PER_MTOK`, `AI_PRICE_OUT_PER_MTOK` | pela tabela do modelo | US$ por milhão de tokens |
| `AI_USER_MONTH_USD` | 1.5 | teto de custo por usuário |
| `AI_GLOBAL_DAY_USD`, `AI_GLOBAL_MONTH_USD` | 5 e 40 | teto de custo do app |
| `STRIPE_LINK_MONTHLY`, `STRIPE_LINK_SEMIANNUAL`, `STRIPE_LINK_ANNUAL` | sem link | `https://buy.stripe.com/...`; o app acrescenta `client_reference_id` e `prefilled_email` |
| `AI_PRICE_MONTHLY`, `AI_PRICE_SEMIANNUAL`, `AI_PRICE_ANNUAL` | `19,90`, `16,90`, `14,90` | preço por mês exibido (inválido cai no padrão) |
| `STRIPE_PORTAL_URL` | sem link | `https://billing.stripe.com/...` |

Perguntas por mês vêm do plano (padrão 30); por dia, 10. Valor inválido em `AI_*` de custo ou modelo desliga a IA paga.

## Limites

| O quê | Limite | Erro |
|---|---|---|
| Corpo de um pedaço | 512.000 bytes (no Neon, medido no jsonb: ver abaixo) | `413 payload_too_large` |
| Corpo das outras rotas | 16 KB | `413 payload_too_large` |
| `seq` | 0 a 1999 | 400 |
| Item | 20 MB | `413 item_too_large` |
| Conta | 100 MB / 200 itens | `413 account_quota` / `413 item_quota` |
| Log de comunicação | 2.000 linhas por item | `413 log_too_long` |
| Escritas | 60 por minuto por usuário | `429 rate_limited` |

Em produção o tamanho conta como o banco guarda (`octet_length(body::text)` do jsonb), que põe espaço depois de cada
`,` e `:`. Numa viagem compacta isso dá cerca de **+11,5%** (400.017 bytes enviados viraram 446.172): mire em
pedaços de até ~450 KB. A resposta do `PUT` traz os `bytes` contados pelo banco, os mesmos do `usage`.
Objetos com muitas chaves curtas ou listas de números pequenos crescem bem mais (`[1,2,3]` vira `[1, 2, 3]`):
por isso o store em memória e o `js/cloud.js` medem do mesmo jeito (`jsonbTextBytes`/`jsonbSize`), e o relatório é
recusado no aparelho acima de 500.000 nessa conta. O caractere NUL (`\u0000`) é recusado com `422` (o Postgres não o
aceita em `text` nem em `jsonb`); o cliente o retira antes de enfileirar.
Cotas, limite por minuto e `views` são atômicos no banco (gatilhos e `app.rate_hit`).

Outros erros: `400 invalid_request`/`invalid_json`/`confirm_required`, `401 unauthorized`, `403 forbidden_origin`,
`404 not_found`, `405 method_not_allowed`, `415 unsupported_media_type`, `422 invalid_request` (o banco recusou um
valor), `500 internal_error`, `502 auth_upstream`.

Para o cliente: `400`, `413` e `422` são definitivos (marcar erro, não repetir); `401` renovar o token; `403 consent_required`
para a fila e mostra o termo; `404` ao enviar para um item apagado descarta a entrada; `503 auth_unavailable` esconde a
nuvem e para de enviar; `429`, outros `5xx` e falha de rede, tentar de novo com recuo.

## Tokens pessoais (acesso de agente)

Com o JWT do login. O token (`elm_pat_` + 32 bytes base64url) só serve no MCP: nas outras rotas é `401`.

| Rota | Corpo | Resposta |
|---|---|---|
| `POST /api/tokens` | `{name, days, includeGps?: false}` (`days`: 7, 30 ou 90) | `201 {token, info}`; o `token` aparece só aqui. Exige o termo atual |
| `GET /api/tokens` | | `{tokens:[{id,name,includeGps,createdAt,expiresAt,lastUsedAt,revokedAt}]}` |
| `DELETE /api/tokens/:id` | | `{success:true}` (revoga) |

Máximo de 5 ativos: `409 token_limit`. Criar token segue o portão do ao vivo (`LIVE_ENABLED=1` e a conta em
`LIVE_ALLOWED_USERS`, senão `403 live_disabled`); listar e revogar funcionam sempre. Com o portão fechado, o
`tools/call` também responde `403 live_disabled` (com `LIVE_ENABLED` diferente de `1`, sem tocar o banco).

## MCP (`POST /api/mcp`, só leitura)

`Authorization: Bearer elm_pat_...`. Streamable HTTP sem estado, revisão 2026-07-28 e `initialize` de 2025-03-26 a
2025-11-25; `GET`/`DELETE` dão `405`, `Origin` de outro site `403`. Ferramentas: `get_live_status`,
`get_live_series`, `wait_for_update`, `list_live_sessions`, `list_items`, `get_trip_summary`. Só `tools/call` vai ao
banco, com 30 por minuto por token (`429`, contado em memória). Token inválido, vencido ou revogado: `401` no
`tools/call` (10 recusas por minuto por IP e vem `429`).

## Notas para as próximas fases

**Cliente (2b):** o `sw.js` atual guarda em cache todo `GET` da mesma origem; precisa ignorar `/api/` antes de qualquer
login (`no-store` não impede o `cache.put`). O log pode conter o VIN na resposta do `0902`.

**API real (2a, feito):** `neon-store.js` e `neon-auth.js` implementam a mesma interface do store em memória e do
stub; `instance.js` escolhe pelo ambiente. Retenção: cron diário da Vercel em `/api/cron/purge` (`CRON_SECRET`,
role `app_maint`), que chama `app.purge_stale()`.

**Conferir na Fase 0:** a lista completa, com o que fazer se falhar, está em `docs/fase0.md`.

**Conferir na Vercel (Fase 0, ainda não verificado):**
- funções `export default { fetch }` em projeto sem framework, com `api/package.json` como `"type":"module"`;
- o que chega em `request.url` depois do rewrite (o roteador aceita o caminho original e `/api/router?path=`);
- quem preenche `x-real-ip` (o limite por IP confia nele);
- instalação de dependências a partir de `api/package.json`;
- teto do corpo das Functions;
- se o deploy pela CLI deixa `.env*` de fora (`outputDirectory: "."` serve a raiz); se não, criar `.vercelignore`.

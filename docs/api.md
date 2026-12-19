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
respondem `503 auth_unavailable`. Ainda não há implementação de produção.

## Regras gerais

- Corpo e resposta em JSON. Toda resposta leva `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `nosniff`.
- `POST`, `PUT` e `DELETE` exigem `Content-Type: application/json` (também sem corpo). Se houver `Origin`, tem de ser o do app.
- Rotas de dados exigem `Authorization: Bearer <jwt>`. O dono vem do `sub` do token, nunca do corpo. Recurso de outro usuário responde 404.
- Erro: `{"error":{"code":"...","message":"texto em pt-BR"}}`. `429` traz `Retry-After` (segundos).
- Datas em ISO 8601.

## Saúde

`GET /api/health` → `200 {"ok":true,"auth":"stub","store":"memory"}` ou `503 {"ok":false,"auth":"off","store":"none"}`.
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

Código vale 10 min, 5 tentativas, reenvio após 30 s, 20 pedidos de login por minuto por IP.
Erros: `invalid_email`, `invalid_otp`, `otp_expired` (400), `too_many_attempts`, `rate_limited` (429).

## Consentimento

| Rota | Corpo | Resposta |
|---|---|---|
| `GET /api/consent` | | `{consent: null ou {vin,gps,version,acceptedAt}, currentVersion: 1}` |
| `PUT /api/consent` | `{vin: bool, gps: bool, version: 1}` | `{consent}` |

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
| `GET /api/account/export` | | `{exportedAt, user, consent, items:[{...,chunks:[{seq,bytes}]}], shares}` |
| `DELETE /api/account` | `{"confirm":"APAGAR"}` | `{success:true}`; apaga dados, links e sessão |

"Baixar meus dados" é o `export` mais um `GET` por pedaço (a resposta de uma Function tem teto de tamanho).
Um JWT já emitido segue válido até vencer (15 min), mas os dados já não existem.

## Limites

| O quê | Limite | Erro |
|---|---|---|
| Corpo de um pedaço | 512.000 bytes | `413 payload_too_large` |
| Corpo das outras rotas | 16 KB | `413 payload_too_large` |
| `seq` | 0 a 1999 | 400 |
| Item | 20 MB | `413 item_too_large` |
| Conta | 100 MB / 200 itens | `413 account_quota` / `413 item_quota` |
| Log de comunicação | 2.000 linhas por item | `413 log_too_long` |
| Escritas | 60 por minuto por usuário | `429 rate_limited` |

Outros erros: `400 invalid_request`/`invalid_json`/`confirm_required`, `401 unauthorized`, `403 forbidden_origin`,
`404 not_found`, `405 method_not_allowed`, `415 unsupported_media_type`, `500 internal_error`.

Para o cliente: `400`, `413` e `422` são definitivos (marcar erro, não repetir); `401` renovar o token; `403 consent_required`
para a fila e mostra o termo; `404` ao enviar para um item apagado descarta a entrada; `503 auth_unavailable` esconde a
nuvem e para de enviar; `429`, outros `5xx` e falha de rede, tentar de novo com recuo.

## Notas para as próximas fases

**Cliente (2b):** o `sw.js` atual guarda em cache todo `GET` da mesma origem; precisa ignorar `/api/` antes de qualquer
login (`no-store` não impede o `cache.put`). O log pode conter o VIN na resposta do `0902`.

**API real (2a):** implementar a interface de `api/_lib/store.js` e um `auth` com os métodos de `api/_lib/stub-auth.js`
(verificação pelo JWKS), passando os dois para `createApi`. No Neon, cotas, limite por minuto e `views` precisam ser
atômicos no SQL. Erros vindos do Neon Auth devem ser convertidos para o formato daqui. `readConfig` hoje desliga tudo
quando existe `DATABASE_URL`.

**Conferir na Vercel (Fase 0, ainda não verificado):**
- funções `export default { fetch }` em projeto sem framework, com `api/package.json` como `"type":"module"`;
- o que chega em `request.url` depois do rewrite (o roteador aceita o caminho original e `/api/router?path=`);
- quem preenche `x-real-ip` (o limite por IP confia nele);
- instalação de dependências a partir de `api/package.json`;
- teto do corpo das Functions;
- se o deploy pela CLI deixa `.env*` de fora (`outputDirectory: "."` serve a raiz); se não, criar `.vercelignore`.

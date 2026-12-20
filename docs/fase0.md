# Fase 0: provisionar Neon + Vercel e conferir o que não dá para testar local

O código de produção já existe (`AUTH_MODE=neon`). Nada aqui foi rodado na nuvem: são os passos para quem vai
provisionar e a lista do que conferir. Ordem: branch `dev` do Neon + deploy de preview primeiro, produção depois.

Comandos em bash, na raiz do repo. Segredos ficam em `.env.local` (ignorado pelo git) ou direto na Vercel. Nunca no git
nem no histórico do shell: quando um comando pede um segredo, prefira colar no prompt interativo.

## 1. Pré-requisitos

- Vercel CLI logada no time certo: `npx vercel whoami`.
- Neon CLI 8.18 ou mais nova (`npm i -g neonctl`, comando `neon`), logada com a mesma conta que a integração vai criar
  (projetos do marketplace ficam na organização Neon ligada à Vercel): `neon me`.
- `psql` (cliente do Postgres) e `openssl`.

## 2. Projeto na Vercel e banco pelo marketplace

```bash
npx vercel link                       # cria o projeto (framework "Other", sem build); .vercel/ já está no .gitignore
npx vercel integration add neon --meta region=gru1 --meta auth=true --billing-plan free_v3
npx vercel env ls                     # o que a integração criou (nomes, sem valores)
```

Conferir:

- [ ] A integração aceitou `auth=true` com `region=gru1`. O Neon Auth só roda em AWS. Se recusar, repetir com a região
      AWS mais próxima e registrar a transferência internacional na política de privacidade.
- [ ] Quais variáveis vieram (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`, algo com `NEON_AUTH`?). A API **não usa**
      `DATABASE_URL` nem `DATABASE_URL_UNPOOLED`: elas são do dono (`neondb_owner`) e passariam por cima da RLS.

```bash
neon projects list                    # anote o id do projeto criado
neon set-context --project-id <id>
neon branches create --name dev       # tudo abaixo primeiro na dev
```

## 3. Aplicar a migration (conexão direta, como dono)

```bash
export DATABASE_URL_UNPOOLED="$(neon connection-string dev)"   # direta (sem -pooler) e como neondb_owner
psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -f db/001_init.sql
psql "$DATABASE_URL_UNPOOLED" -c "select * from app.schema_migrations"
psql "$DATABASE_URL_UNPOOLED" -c "select rolname, rolbypassrls from pg_roles where rolname in (current_user, 'app_rw', 'app_maint')"
```

- [ ] `app_rw` e `app_maint` com `rolbypassrls = f`. Se o dono vier `t`, mais um motivo para a API nunca usar a URL dele.
- [ ] Rodar o arquivo de novo não dá erro (é idempotente).

## 4. Senhas das roles e as duas URLs da API

```bash
neon roles reset-password app_rw --branch dev       # imprime a senha
neon roles reset-password app_maint --branch dev
psql "$DATABASE_URL_UNPOOLED" -c "alter role app_rw login" -c "alter role app_maint login"
neon connection-string dev --role-name app_rw --pooled      # vira DATABASE_URL_APP
neon connection-string dev --role-name app_maint --pooled   # vira DATABASE_URL_MAINT
# (sem essas opções na sua versão da CLI, monte a URL à mão, como abaixo)
```

- [ ] `reset-password` funciona em role criada por SQL sem senha. Se não funcionar: no `psql`, `\password app_rw`
      (pergunta a senha sem ela ir para o histórico), use 60+ bits aleatórios (`openssl rand -hex 16`), e monte a URL à
      mão: `postgresql://app_rw:<senha>@<host-com--pooler>/neondb?sslmode=require`.
- [ ] As duas URLs usam o host **com** `-pooler`.
- [ ] Teste rápido: `psql "<DATABASE_URL_APP>" -c "select count(*) from app.item"` dá `0` (sem contexto a RLS não mostra nada)
      e `psql "<DATABASE_URL_APP>" -c "select * from neon_auth.user limit 1"` dá `permission denied`.

Branch filha copia roles e senhas da mãe: ao criar outra branch que precise de isolamento, resete as senhas nela.

## 5. Neon Auth (código por e-mail)

```bash
neon neon-auth status --branch dev                      # URL do Auth da branch
neon neon-auth domain add https://<projeto>.vercel.app  # origem do app (sem barra no fim)
neon neon-auth domain list
```

- `NEON_AUTH_BASE_URL`: a URL do Auth da branch (inclui o caminho, termina em `/auth`).
- `NEON_AUTH_JWKS_URL`: a URL do JWKS mostrada no Console (Auth > Configuration). Não adivinhe o caminho.
- [ ] Email OTP habilitado na branch. Para testar, o SMTP compartilhado do Neon basta; para produção, SMTP próprio
      (Brevo) pelo checklist: https://neon.com/docs/auth/production-checklist.md, ou o webhook da seção 9, que
      troca o e-mail padrão (em inglês, não editável) pelo nosso, em pt-BR.
- [ ] Toda origem que vai chamar o login está nos trusted domains. A API manda `Origin: https://<host da requisição>`;
      URL de preview muda a cada deploy: use um alias fixo de preview ou cadastre a URL antes de testar.

## 6. Variáveis na Vercel

Valores de produção apontam para a branch principal; os de Preview, para a `dev`.

```bash
openssl rand -hex 32      # IP_HASH_SALT (um valor)
openssl rand -hex 32      # CRON_SECRET (outro valor)
for name in AUTH_MODE DATABASE_URL_APP DATABASE_URL_MAINT NEON_AUTH_BASE_URL NEON_AUTH_JWKS_URL IP_HASH_SALT CRON_SECRET; do
  npx vercel env add "$name" preview      # cola o valor no prompt
done
```

`AUTH_MODE=neon`. Modelo comentado em `.env.example`. Opcionais: `NEON_AUTH_ISSUER`, `NEON_AUTH_AUDIENCE`,
`NEON_AUTH_DELETE_USER` (ver abaixo).

## 7. Deploy de preview e o que conferir

```bash
npx vercel deploy                     # preview
export APP=https://<url-do-preview>
curl -s "$APP/api/health"             # esperado: {"ok":true,"auth":"neon","store":"neon"}
```

Se o health der `503`: nos logs da Function, `api: modo neon não carregou` com `ERR_MODULE_NOT_FOUND` quer dizer que a
Vercel não instalou `api/package.json`. Plano B: mover `dependencies` para um `package.json` na raiz (sem `"type"`,
para não mudar os testes) e ajustar a exceção no CONTRIBUTING. Sem nenhuma linha de log, falta variável (ver `config.js`).

Login de ponta a ponta com curl (o cookie fica no arquivo `jar`, apague no fim):

```bash
curl -s -c jar -H 'content-type: application/json' -H "origin: $APP" \
  -d '{"email":"voce@exemplo.com","type":"sign-in"}' "$APP/api/auth/email-otp/send-verification-otp"
curl -s -b jar -c jar -H 'content-type: application/json' -H "origin: $APP" \
  -d '{"email":"voce@exemplo.com","otp":"<código do e-mail>"}' "$APP/api/auth/sign-in/email-otp"
curl -s -b jar "$APP/api/auth/get-session"
TOKEN=$(curl -s -b jar "$APP/api/auth/token" | sed 's/.*"token":"\([^"]*\)".*/\1/')
curl -s -H "authorization: Bearer $TOKEN" "$APP/api/account"
rm jar
```

Conferir (nada disso foi verificado ainda):

- [ ] **Funções:** `export default { fetch }` roda em projeto sem framework; `/api/health` cai em `api/health.js` e o
      resto em `api/router.js` (o roteador aceita o caminho original e `/api/router?path=`).
- [ ] **JWT:** decodifique o payload (`echo "$TOKEN" | cut -d. -f2 | base64 -d`). `alg` no cabeçalho = `EdDSA`;
      `iss` = origem de `NEON_AUTH_BASE_URL` (senão, `NEON_AUTH_ISSUER` com o valor real); `sub` com até 128 caracteres;
      `exp - iat` = 900. Se houver `aud`, decidir se vale fixar com `NEON_AUTH_AUDIENCE`.
- [ ] **Cookies do Neon Auth:** o `elm_session` é base64url de um JSON `{nome: valor}`. Ver quais nomes vieram
      (esperado algo terminando em `session_token`), se cabe em ~3,5 KB e se a sessão continua viva depois de um dia
      (renovação via `get-session`).
- [ ] **Códigos de erro reais do Neon Auth:** código errado deve virar `invalid_otp`, código vencido `otp_expired`,
      tentativas demais `too_many_attempts`. Anotar validade do código e número de tentativas (o stub usa 10 min e 5) e
      atualizar `docs/api.md`. Se vier um `code` diferente, ajustar `mapUpstream` em `neon-auth.js`.
- [ ] **IP:** a Vercel preenche `x-real-ip` (o limite por IP confia nele) e o Neon Auth respeita o `x-forwarded-for`
      que mandamos. Se ele usar o IP da Vercel, o limite dele vale para todos os usuários juntos: medir.
- [ ] **Origem:** sem o domínio nos trusted domains, o Neon Auth recusa (esperado `invalid domain` / 403 → a API devolve
      400 ou 502). Com o domínio, passa.
- [ ] **Apagar a conta no Neon Auth:** a skill não documenta como apagar usuário no Managed Auth. Na `dev`, ligar
      `NEON_AUTH_DELETE_USER=1`, apagar a conta pelo app e conferir como dono:
      `psql "$DATABASE_URL_UNPOOLED" -c "select id, email from neon_auth.\"user\" where email = 'voce@exemplo.com'"`.
      Se a linha some, manter a variável em produção. Se não (endpoint desligado, sessão "velha" demais), deixar a
      variável desligada e apagar à mão pelo Console (Auth > Users) a cada pedido, dentro do prazo da LGPD; e anotar
      aqui. Não apagar linhas de `neon_auth` por SQL.
- [ ] **Cron:** `curl -s -H "authorization: Bearer <CRON_SECRET>" "$APP/api/cron/purge"` devolve as três contagens;
      sem o cabeçalho, `401`. Em produção, conferir em Settings > Cron Jobs que `/api/cron/purge` aparece (no Hobby roda
      uma vez por dia, em horário aproximado) e, no dia seguinte, a linha `cron purge {...}` nos logs.
- [ ] **Arquivos:** `curl -I "$APP/.env.local"` e `curl -I "$APP/api/_lib/config.js"` dão 404. Se não, criar
      `.vercelignore` com `.env*`.
- [ ] **Tamanho:** um `PUT` de pedaço com ~500 KB passa pelo teto do corpo da Function (4,5 MB na documentação da
      Vercel) e o banco conta uns 11,5% a mais (jsonb). Pedaço compacto acima de ~459 KB pode dar `413`.
- [ ] **Plano Free:** primeira consulta depois de o compute dormir demora (centenas de ms). Se a cota acabar, o driver
      HTTP devolve 402 e a API responde 500.

## 8. Produção

Repetir os passos 3 a 6 na branch principal (não na `dev`), com senhas próprias, `NEON_AUTH_BASE_URL`/JWKS da
principal, trusted domain do endereço final e as variáveis no ambiente `production`. Depois `npx vercel deploy --prod`
e o mesmo roteiro do passo 7. SMTP próprio antes de abrir para usuários.

## 9. E-mail do código pelo webhook (opcional)

No Managed Better Auth o texto do e-mail não é editável. Assinando o evento `send.otp`, o Neon **para de mandar o
e-mail dele** e chama `POST /api/webhooks/neon-auth`, que manda o nosso pelo Brevo. Cuidado: se a rota falhar nas 3
tentativas, o app continua recebendo `200` do Neon e **ninguém recebe o código**, sem erro nenhum na tela. Por isso a
ordem abaixo importa. Doc: https://neon.com/docs/auth/guides/webhooks

**Ligar, nesta ordem:**

1. No Brevo: remetente ou domínio verificado (Senders, Domains, com SPF e DKIM) e uma chave de API
   (SMTP & API > API Keys).
2. Na Vercel, ambiente `production`: `BREVO_API_KEY`, `MAIL_FROM_EMAIL` (o remetente verificado) e, se quiser,
   `MAIL_FROM_NAME` (padrão `ELM327 Scanner`). `NEON_AUTH_JWKS_URL` já existe (seção 5).
   ```bash
   for name in BREVO_API_KEY MAIL_FROM_EMAIL; do npx vercel env add "$name" production; done
   ```
3. Conferir que o JWKS do login é o mesmo das chaves do webhook. A doc do webhook usa
   `<NEON_AUTH_BASE_URL>/.well-known/jwks.json`; compare com `NEON_AUTH_JWKS_URL`:
   ```bash
   diff <(curl -s "$NEON_AUTH_BASE_URL/.well-known/jwks.json") <(curl -s "$NEON_AUTH_JWKS_URL") && echo mesmo JWKS
   ```
   Se forem diferentes, cadastre `NEON_AUTH_WEBHOOK_JWKS_URL` com o primeiro.
4. Deploy de produção (`npx vercel deploy --prod`). Use o **domínio de produção**: preview fica atrás da Deployment
   Protection da Vercel, o Neon levaria `401` dela e todo código se perderia. E o endereço **final**: o Neon não
   segue redirecionamento (`3xx`), então se o domínio sem `www` redireciona para o com `www` (ou o contrário), use o
   que responde direto.
5. Testar a rota sem ligar nada (o `$APP` da seção 7 é o do preview: troque):
   ```bash
   export APP=https://<domínio de produção>
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' "$APP/api/webhooks/neon-auth"
   ```
   Esperado: `401` (rota no ar e configurada, recusou por falta de assinatura). `503` = falta variável; `3xx` =
   endereço redireciona, use o final; `401` com página HTML da Vercel = Deployment Protection. Corrija antes de seguir.
6. Só agora ligar no Console: **Settings > Better Auth > Webhooks** da branch que o app usa (a configuração é por
   branch), URL `https://<domínio de produção>/api/webhooks/neon-auth`, evento **só `send.otp`**, timeout 8 s
   (máximo 10; com 5 s, JWKS frio + Brevo + Function fria ficam no limite). Pela CLI:
   `neon neon-auth config webhook update --enabled --url <url> --enabled-events send.otp --timeout 8`.
7. Login de verdade (passo 7, primeiro `curl`) com um e-mail seu. Tem de chegar o e-mail novo, em pt-BR. Nos logs da
   Function: `webhook: send.otp entregue ao brevo <event id>`. Se não chegar em 1 minuto, **desligue o webhook**
   (abaixo) e veja nos logs: `webhook: recusado invalid_signature` (JWKS errado, item 3), `webhook: brevo recusou 401`
   (chave) ou `400` (remetente não verificado).

**Desligar** (ou ao trocar chave, remetente ou JWKS): primeiro desligue o webhook no Console (mesma tela, desmarque
`send.otp` ou desative; pela API, `PUT .../projects/{project_id}/branches/{branch_id}/auth/webhooks` com
`"enabled": false`), e o Neon volta a mandar o e-mail padrão dele. Confira com `neon neon-auth config webhook get`. Só depois mexa nas variáveis ou faça
deploy. Apagar as variáveis com o webhook ligado faz a rota responder `503` e ninguém recebe o código.

Monitorar: o Neon não avisa o app quando a entrega falha. Vale um alerta nos logs da Vercel para `webhook: brevo` e
`webhook: recusado`, e olhar o painel de transacionais do Brevo (bounces, bloqueios) de vez em quando. O Brevo grátis
tem limite diário de envios; cada pedido de código é um e-mail.

## Testar o SQL sem a nuvem

O store do Neon é conferido contra um Postgres local em `test/api/neon-pg.test.js` (pulado sem as variáveis). Sem
Docker, com os binários do Postgres (ex.: `scoop install postgresql`), numa pasta fora do repo:

```bash
initdb -D ./pgdata -U postgres -A scram-sha-256 -W          # pede a senha do superusuário
pg_ctl -D ./pgdata -o "-p 54329 -c listen_addresses=127.0.0.1" -l pg.log start
psql -h 127.0.0.1 -p 54329 -U postgres -c "create role neondb_owner login password '<senha>' createrole nobypassrls" \
  -c "create database neondb owner neondb_owner"
psql "postgres://neondb_owner:<senha>@127.0.0.1:54329/neondb" -v ON_ERROR_STOP=1 -f <repo>/db/001_init.sql
psql "postgres://neondb_owner:<senha>@127.0.0.1:54329/neondb" \
  -c "alter role app_rw login password '<senha-rw>'" -c "alter role app_maint login password '<senha-maint>'"
mkdir deps && (cd deps && npm init -y && npm i pg jose)      # fora do repo
```

```bash
export ELM_PG_APP=postgres://app_rw:<senha-rw>@127.0.0.1:54329/neondb
export ELM_PG_MAINT=postgres://app_maint:<senha-maint>@127.0.0.1:54329/neondb
export ELM_PG_OWNER=postgres://neondb_owner:<senha>@127.0.0.1:54329/neondb
export ELM_DEPS_DIR=$PWD/deps
node --test test/api/neon-pg.test.js test/api/neon-auth.test.js   # na raiz do repo; leva uns 3 min
pg_ctl -D ./pgdata stop
```

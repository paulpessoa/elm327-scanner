# Assinatura do Mecânico IA na Stripe

Faça tudo primeiro no **modo de teste**. Depois repita no modo real: produtos, links, webhook e segredo são
separados em cada modo.

Antes de começar, aplique `db/003_ai.sql` e dê senha à role `app_billing` (`db/README.md`).

## 1. Produto e preços

Um produto ("Mecânico IA") com três preços recorrentes em BRL. Os valores têm de bater com os que o app mostra.

| Plano | Valor | Cobrança | Variável do link |
|---|---|---|---|
| Mensal | R$ 19,90 | a cada 1 mês | `STRIPE_LINK_MONTHLY` |
| Semestral | R$ 101,40 | a cada 6 meses (intervalo personalizado) | `STRIPE_LINK_SEMIANNUAL` |
| Anual | R$ 178,80 | a cada 1 ano | `STRIPE_LINK_ANNUAL` |

## 2. Três Payment Links

Um para cada preço. Em cada um, ligue a coleta de consentimento com os termos de serviço (a Stripe pede o endereço
dos termos nos dados públicos da conta: `https://app.example.com/termos.html`). Em "Após o pagamento", escolha redirecionar para `https://app.example.com/#conta`
(troque pelo domínio do app).

Quem assina tem de abrir o link **pelo app**: ele acrescenta `?client_reference_id=<user.id>`, e é assim que o
pagamento é ligado à conta. Um link mandado sem isso cobra, mas não libera nada (libere à mão com
`scripts/grant-ai.mjs`).

## 3. Portal do cliente

Em Configurações > Billing > Portal do cliente, ative o link do portal e permita cancelar a assinatura
**no fim do período** (nunca na hora).
O endereço vai em `STRIPE_PORTAL_URL`.

## 4. Webhook

Em Developers > Webhooks, crie um endpoint para `https://app.example.com/api/webhooks/stripe` com os eventos:

- `checkout.session.completed` (liga a assinatura à conta; se já veio paga, libera por 2 dias até o `invoice.paid`.
  Se a conta já paga outra assinatura, nada muda e o log mostra `conflict`: cancele e reembolse a repetida no painel)
- `invoice.paid` (libera e renova: fim do período + 3 dias)
- `customer.subscription.updated` (cancelamento no fim do período)
- `customer.subscription.deleted` (encerra na hora)
- `charge.refunded` (só aparece no log)
- `charge.dispute.created` (só aparece no log)
- `invoice.payment_failed` (opcional; o app não faz nada, o plano vence sozinho)

**Reembolso**: o reembolso sozinho não encerra o plano. No painel, reembolse **e** cancele a assinatura na hora.

Anote a **versão da API** do endpoint (aparece na tela dele). O código aceita os dois formatos conhecidos de
`invoice.paid`; se trocar a versão, faça um pagamento de teste de novo.

Copie o "Signing secret" (`whsec_...`) do endpoint. O do teste, o do modo real e o do `stripe listen` são
diferentes.

Se a mesma conta da Stripe tiver assinaturas de **outros produtos**, faturas, reembolsos e cancelamentos delas
chegam aqui: nas primeiras 24 h recebem 503 (assinatura desconhecida) e depois são aceitas e ignoradas.

## 5. Variáveis na Vercel

| Variável | Valor |
|---|---|
| `STRIPE_LINK_MONTHLY`, `STRIPE_LINK_SEMIANNUAL`, `STRIPE_LINK_ANNUAL` | os três Payment Links |
| `STRIPE_PORTAL_URL` | link do portal do cliente |
| `STRIPE_WEBHOOK_SECRET` | o `whsec_...` do endpoint |
| `DATABASE_URL_BILLING` | URL da role `app_billing`, host com `-pooler` |
| `AI_ALLOWED_EMAILS` | quem vê o botão, separados por vírgula (ex.: `pessoa@example.com`) |

Opcional: `AI_PLAN_QUESTIONS` (perguntas por mês liberadas pela assinatura, padrão 30). Depois de salvar,
publique de novo. Sem `STRIPE_WEBHOOK_SECRET` ou `DATABASE_URL_BILLING` o webhook responde 503.

**Teto geral de gasto**: aumente `AI_GLOBAL_DAY_USD` e `AI_GLOBAL_MONTH_USD` conforme o número de assinantes
(cerca de US$ 1,50 por assinante no mês). Os padrões, 5 e 40, cobrem só uns 25 assinantes usando tudo.

## 6. Testar

1. Entre no app com um e-mail liberado, abra o Mecânico IA e assine com o cartão `4242 4242 4242 4242`
   (validade futura, qualquer CVC).
2. No painel do webhook, `checkout.session.completed` e `invoice.paid` devem terminar com 200. Se o
   `invoice.paid` chegar primeiro, ele leva 503 e passa quando a Stripe tentar de novo (dá para reenviar pelo painel).
3. O app deve mostrar o plano ativo. Cancele pelo portal (vale até o fim do período);
   para conferir o encerramento na hora, reembolse e cancele a assinatura pelo painel.

## Seu user id

No app: **Minha conta > baixar dados**. No arquivo baixado, é o `user.id`. É o id usado em
`scripts/grant-ai.mjs` e em `AI_ALLOWED_USERS`.

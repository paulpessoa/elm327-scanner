# Conectar um agente ao ELM327 (MCP)

> Status: implementado, mas vem desligado. Só funciona com a `db/002_live_mcp.sql` aplicada, o servidor com
> `LIVE_ENABLED=1` e a sua conta em `LIVE_ALLOWED_USERS`. O desenho está em [ao-vivo-mcp.md](ao-vivo-mcp.md) e o
> contrato em [api.md](api.md).

Com o MCP, o Claude Code (ou outro agente) lê o estado do carro e as viagens que você enviou para a nuvem. Ele só
lê. Nenhum agente consegue mandar comando ao carro.

## O que você precisa

- Uma conta na nuvem (entrar com o seu e-mail), liberada no servidor para o ao vivo, com o termo aceito.
- O botão Ao vivo ligado no app, com o ELM327 conectado.
- Um token criado em Ajustes > Conectar agente.
- O Claude Code instalado.

## 1. Criar o token

1. Abra Ajustes e toque em Conectar agente. A linha aparece mesmo sem conta: sem login, o botão leva para entrar e volta.
2. Em Nome, dê um nome, por exemplo, o aparelho onde o agente roda.
3. Em Vale por, escolha 7, 30 ou 90 dias.
4. A localização (GPS) vem desligada. A opção só aparece se o seu termo permite GPS.
5. Toque em Gerar token. Se o termo ainda não foi aceito, ele aparece numa folha curta; aceito, o token sai em seguida.
6. Toque em Copiar (copia só o token) ou em Copiar comando. Ele aparece uma vez só. Cabem no máximo 5 tokens ativos.

Trate o token como uma senha. Não cole em e-mail, print ou conversa.

## 2. Conectar no Claude Code

A tela já mostra o comando completo (botão Copiar comando). Ele tem este formato, com `<token>` no lugar do token:

```bash
claude mcp add --transport http elm327 https://elm327-pi.vercel.app/api/mcp \
  --header "Authorization: Bearer <token>"
```

O token vai no cabeçalho `Authorization`, nunca na URL.

Para conferir, rode `claude mcp list` no terminal, ou abra `/mcp` dentro do Claude Code. O servidor `elm327` deve
aparecer como conectado, com 6 ferramentas. Conectar só confere o formato do token: um token errado ou revogado só é
recusado no primeiro uso de uma ferramenta.

## 3. Perguntas que você pode fazer

Depois de conectar, pergunte no Claude Code como faria com um colega:

- "Como está o carro agora? Tem algum alerta ativo?"
- "Qual foi a rotação do motor nos últimos 15 minutos?"
- "Teve algum código de falha nesta sessão?"
- "A conexão com o adaptador caiu hoje? Quantas vezes?"
- "Quais sessões ao vivo eu tive esta semana?"
- "Mostra as últimas viagens que enviei para a nuvem."
- "Fica de olho e me avisa quando aparecer um alerta novo."

Na última pergunta, o agente espera até 20 segundos por novidades e consulta de novo. Ele não mantém uma conexão aberta
permanente. Se ele perguntar pouco antes de a viagem começar, pode levar até 1 minuto para enxergar a sessão.

Numa medição local (servidor de teste, modo demonstração, 15 amostras, 20/12/2026), do envio pelo celular até o agente
receber foram 1,8 s na mediana e no máximo 2,0 s. Somando o lote de até 2 s, o total fica em cerca de 2 a 4 s.

Se o modo ao vivo não estiver ligado, o agente vê só o que já foi enviado para a nuvem. Os envios aparecem só com os
dados de identificação: o resumo da viagem (km, consumo) ainda vem vazio.

## Ferramentas

| Ferramenta | Para que serve |
|---|---|
| `get_live_status` | Estado atual: carro, último dado, valores com idade, alertas e últimos eventos |
| `get_live_series` | Valores de até 8 sensores nos últimos 15 minutos |
| `wait_for_update` | Espera até 20 segundos por dados ou eventos novos |
| `list_live_sessions` | Sessões ao vivo recentes, com início, fim e motivo |
| `list_items` | Viagens, logs e relatórios enviados (só dados de identificação) |
| `get_trip_summary` | Dados do envio e a sessão ao vivo da mesma viagem (o campo de resumo ainda vem vazio) |

## O que o agente não faz

- Não escreve, não apaga e não envia comandos ao carro.
- Não vê o VIN, porque o VIN nunca entra no modo ao vivo.
- Não vê a localização, a não ser que o token tenha GPS liberado e o termo também permita.

## Revogar o acesso

Em Ajustes > Conectar agente, na lista de tokens, toque em Revogar no token. O agente perde o acesso em até 1 minuto. Os seus envios
não são apagados. O token só vale em `/api/mcp`.

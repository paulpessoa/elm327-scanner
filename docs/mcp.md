# Conectar um agente ao ELM327 (MCP)

> Status: planejado. Isto ainda não está no ar. O texto descreve como a ligação vai funcionar, conforme o desenho em
> `docs/ao-vivo-mcp.md`.

Com o MCP, o Claude Code (ou outro agente) lê o estado do carro e as viagens que você enviou para a nuvem. Ele só
lê. Nenhum agente consegue mandar comando ao carro.

## O que você precisa

- Uma conta na nuvem (entrar com o seu e-mail).
- O modo ao vivo ligado no app, com o ELM327 conectado.
- Um token criado em Minha conta.
- O Claude Code instalado.

## 1. Criar o token

1. Abra Minha conta e vá até Tokens para agentes.
2. Toque em Criar token e dê um nome, por exemplo, o aparelho onde o agente roda.
3. Escolha a validade: 7, 30 ou 90 dias.
4. A localização (GPS) vem desligada. Ligue só se quiser que o agente veja por onde o carro passou.
5. Copie o token agora. Ele aparece uma vez só.

Trate o token como uma senha. Não cole em e-mail, print ou conversa.

## 2. Conectar no Claude Code

Rode este comando, trocando `<token>` pelo token copiado:

```bash
claude mcp add --transport http elm327 https://elm327-pi.vercel.app/api/mcp \
  --header "Authorization: Bearer <token>"
```

O token vai no cabeçalho `Authorization`, nunca na URL.

Para conferir, rode `claude mcp list` no terminal, ou abra `/mcp` dentro do Claude Code. O servidor `elm327` deve
aparecer como conectado, com 6 ferramentas.

## 3. Perguntas que você pode fazer

Depois de conectar, pergunte no Claude Code como faria com um colega:

- "Como está o carro agora? Tem algum alerta ativo?"
- "Qual foi a rotação do motor nos últimos 15 minutos?"
- "Teve algum código de falha nesta sessão?"
- "A conexão com o adaptador caiu hoje? Quantas vezes?"
- "Quais sessões ao vivo eu tive esta semana?"
- "Mostra as últimas viagens que enviei para a nuvem."
- "Quantos quilômetros fiz na última viagem e qual foi a média de consumo?"
- "Fica de olho e me avisa quando aparecer um alerta novo."

Na última pergunta, o agente espera até 20 segundos por novidades e consulta de novo. Ele não mantém uma conexão aberta.

Se o modo ao vivo não estiver ligado, o agente vê só o que já foi enviado para a nuvem. O resumo de uma viagem só
aparece quando a viagem tem resumo.

## Ferramentas

| Ferramenta | Para que serve |
|---|---|
| `get_live_status` | Estado atual: carro, último dado, valores com idade, alertas e últimos eventos |
| `get_live_series` | Valores de até 8 sensores nos últimos 15 minutos |
| `wait_for_update` | Espera até 20 segundos por dados ou eventos novos |
| `list_live_sessions` | Sessões ao vivo recentes, com início, fim e motivo |
| `list_items` | Viagens, logs e relatórios enviados (só dados de identificação) |
| `get_trip_summary` | Resumo de uma viagem, quando ela tem resumo |

## O que o agente não faz

- Não escreve, não apaga e não envia comandos ao carro.
- Não vê o VIN, porque o VIN nunca entra no modo ao vivo.
- Não vê a localização, a não ser que o token tenha GPS liberado e o termo também permita.

## Revogar o acesso

Em Minha conta, na lista de tokens, toque em Revogar no token. O agente perde o acesso em até 1 minuto. Os seus envios
não são apagados.

[English](README.md) | **Português**

# ELM327 Scanner

Scanner OBD-II que roda no navegador e conversa com adaptadores ELM327 via **Web Bluetooth** (BLE) ou **Web Serial** (Bluetooth clássico/USB). Sem build e sem conta obrigatória: tudo fica no aparelho. Uma conta opcional pode enviar logs, viagens e relatórios para a nuvem; ela funciona em https://elm327-pi.vercel.app. Há também um modo ao vivo opcional e um servidor MCP somente leitura para agentes de IA, os dois desligados por padrão no servidor.

[![Abrir o app](https://img.shields.io/badge/Abrir%20o%20app-ao%20vivo-2ea44f?style=for-the-badge)](https://paulpessoa.github.io/elm327-scanner/) [![testes](https://github.com/paulpessoa/elm327-scanner/actions/workflows/test.yml/badge.svg)](https://github.com/paulpessoa/elm327-scanner/actions/workflows/test.yml)
![JavaScript puro](https://img.shields.io/badge/JavaScript-puro-f7df1e?logo=javascript&logoColor=000) ![PWA](https://img.shields.io/badge/PWA-offline-5a0fc8?logo=pwa&logoColor=fff) ![Web Bluetooth](https://img.shields.io/badge/Web%20Bluetooth-BLE-0082fc?logo=bluetooth&logoColor=fff) ![Web Serial](https://img.shields.io/badge/Web%20Serial-SPP%20%2F%20USB-555) ![Sem build](https://img.shields.io/badge/build-nenhum-brightgreen) ![licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)

Sem adaptador? Use o **Modo demonstração**, um ELM327 simulado com motor virtual.

![Painel completo no computador, com ponteiro de RPM, velocidade, temperatura, consumo e sonda lambda](docs/screenshots/desktop-dashboard.png)

| Modo simples | Painel no celular | Sondas lambda | Vistoria de usado |
|---|---|---|---|
| ![Modo simples no celular](docs/screenshots/mobile-simple.png) | ![Painel completo no celular](docs/screenshots/mobile-dashboard.png) | ![Osciloscópio das sondas pré e pós-catalisador](docs/screenshots/lambda.png) | ![Laudo da vistoria de carro usado](docs/screenshots/inspection.png) |

<sub>Imagens do modo demonstração (motor simulado).</sub>

**App ao vivo:** https://paulpessoa.github.io/elm327-scanner/

## Sobre / Problema

Adaptadores ELM327 baratos estão em todo lugar, mas a maioria dos apps que usam esses adaptadores é fechada, cheia de anúncio ou pede conta. Este projeto resolve uma necessidade simples: **chegar na oficina sabendo o que o carro está dizendo**. O app lê o que a central do motor já informa pela tomada OBD-II (sensores, códigos de falha, sondas lambda e consumo). Assim dá para acompanhar a saúde do carro, conversar com o mecânico com dados na mão e evitar trocar peça no chute.

É seguro por natureza: o OBD-II genérico serve para **ler**. A única escrita que o app faz é apagar códigos de falha (modo `04`), e só quando você confirma. Reprogramar módulos, codificar peças ou mexer em imobilizador exige ferramentas e códigos de acesso da montadora, que este app não tem nem tenta usar. Ele não substitui o mecânico: é o "exame" que você leva para a consulta.

## Funcionalidades

- **Feito para o suporte do carro**: barra fixa embaixo (Painel, Viagens, Falhas, Ferramentas, Ajustes), em pé ou deitado, e um botão só para conectar. O botão Voltar do celular navega entre as telas (rotas por `#`).
- **Vários veículos**: cada carro tem os próprios dados (consumo, preço do combustível, calibração, alertas, viagem, linha de base, manutenção e abastecimentos).
- **Painel personalizável**: várias páginas com mostradores de **ponteiro, arco, digital, barra, barra vertical e gráfico**, cada um com escala, cor, tamanho, marca de pico, mín/méd/máx e **histórico embutido** (10 s a 15 min). Toque e segure para configurar; tela cheia deitada para o suporte.
- **Modo simples** (padrão em instalação nova): um "Tudo certo / Atenção / Procure um mecânico" e quatro cartões grandes (água, bateria, consumo agora e média).
- **Falhas conferidas ao conectar**: lê os códigos armazenados e pendentes, avisa quando aparece um código novo e explica os mais comuns em português simples.
- **Botão "i" em cada sensor**: o que é o valor, se está normal agora (motor frio/quente, lenta ou andando), causas comuns e comparação com a linha de base do seu carro.
- **Vistoria de usado**: laudo em uns 40 s com falhas armazenadas, pendentes e **permanentes**, sinais de **códigos apagados há pouco** (km e partidas a frio desde a limpeza, monitores incompletos), bateria, temperatura, mistura, marcha lenta, chassi e hodômetro da central quando o carro informa. Salva em PDF.
- **Viagens**: uma por conexão, com km, km/L, custo, tempo parado, giro alto, acelerações, frenagens e **curvas** fortes (pelo sensor de movimento do celular), avaliação do estilo e dicas.
- **Rever a viagem**: cada viagem grava leituras, trajeto do GPS e eventos no IndexedDB; reprodução de 1× a 60× com os mostradores do seu painel, linha do tempo e trajeto colorido pela velocidade. Exporta CSV. Guarda as 30 viagens mais recentes.
- **Quilometragem e trocas**, **abastecimentos** (km/L real entre tanques cheios e até quantos % do preço da gasolina o etanol compensa no seu carro).
- **Alertas por sensor** (mín./máx.) com atraso e histerese: o mostrador fica vermelho, toca, vibra e manda notificação do sistema.
- **Sondas lambda**: osciloscópio da pré e da pós-catalisador com leitura prioritária, trocas por 10 s, frequência, amplitude, tempo no rico, tempo de resposta, **índice do catalisador**, diagnóstico automático (só em malha fechada) e **teste de resposta**. Suporta sondas de banda larga.
- **Consumo**: L/h, km/L instantâneo e da viagem, **km/L de cada km rodado**, L/100 km e custo. Os litros vêm da ECU (PID `5E`), do MAF ou da pressão do coletor (speed-density), e o app mostra qual. **GPS do celular** opcional como fonte da distância.
- **Fora do app**: manter a tela ligada (Wake Lock), **janela flutuante** (picture-in-picture), valores no **player da tela bloqueada** do Android e notificação fixa.
- **Ficha do adaptador**: versão, teste de clone, protocolo, PIDs suportados, padrão OBD, combustível, VIN e serviços GATT. Tensão da bateria (`ATRV`) com calibração (`ATCV`).
- **Falhas**: lê (`03`), pendentes (`07`), permanentes (`0A`), apaga (`04`), monitores de prontidão e congelamento (`02`).
- **Compartilhar / perguntar à IA**: exporta a tela atual ou o relatório completo em JSON, ou abre ChatGPT, Claude ou Gemini com uma pergunta pronta de mecânico.
- **Backup** (exporta e importa painéis, alertas, viagem e ajustes), funciona **offline** e instala como **PWA**.
- **Conta opcional**: entra com um código enviado por e-mail para mandar logs, viagens e relatórios para a nuvem e criar um link de compartilhamento que expira. Sem conta, o app funciona como descrito acima. A API roda na Vercel com o Neon Postgres (https://elm327-pi.vercel.app); no GitHub Pages a conta não aparece.
- **Ao vivo e MCP para agentes** (opcional): o botão "Ao vivo" envia o que muda enquanto você dirige, e o Claude Code ou outro agente acompanha a viagem por um servidor MCP somente leitura, com token pessoal. O servidor mantém tudo desligado a não ser com `LIVE_ENABLED=1` e a conta em `LIVE_ALLOWED_USERS`. Ver [docs/mcp.md](docs/mcp.md) e [docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md).
- **Modo demonstração**: um ELM327 falso (CAN 11 bit 500k) que responde aos mesmos comandos AT e OBD, então o app inteiro roda sem carro.

### Compatibilidade

| | Web Bluetooth (BLE) | Web Serial (Bluetooth clássico/USB) | Janela flutuante | Tela bloqueada |
|---|---|---|---|---|
| Chrome Android (Samsung: use o Chrome, não o Samsung Internet) | sim | depende da versão | sim | sim (player de mídia) |
| Chrome/Edge Windows, Mac, Linux | sim | sim (117+) | sim | controle de mídia |
| iPhone | só pelo app Bluefy | não | não | não |

O Bluetooth exige HTTPS ou `localhost`, e não funciona se a página estiver dentro de um iframe.

## Stack

| Camada | Tecnologia | Por quê |
|---|---|---|
| Interface | HTML + CSS puros (`index.html`, `app.css`), Canvas 2D nos mostradores e gráficos | Sem framework nem build no front: clonar, servir e pronto. O canvas aguenta 6 tipos de mostrador com dezenas de atualizações por segundo. |
| Lógica | JavaScript puro, arquivos `<script>` clássicos no escopo global | Uma biblioteca vendorizada (driver.js); a ordem no `index.html` define a ordem de carga. |
| Conexão | Web Bluetooth (GATT com notificação/escrita), Web Serial (SPP / USB, 38400 baud) | Falar com clones ELM327 baratos direto do navegador, sem app nativo. |
| Protocolo | Comandos AT do ELM327 + modos OBD-II SAE J1979 `01 02 03 04 07 09 0A` | Diagnóstico genérico (OBD-II, EOBD, OBDBr), só leitura exceto apagar códigos, com detecção automática do protocolo e fallback um a um. |
| Armazenamento | `localStorage` (configuração validada ao carregar), IndexedDB (gravação das viagens) | Local-first: o dado fica no aparelho, a não ser que o usuário exporte ou entre na conta opcional e envie. |
| Offline / instalação | Service worker (rede primeiro), Web App Manifest | Abre na garagem sem sinal; instala no Android. |
| APIs do aparelho | Geolocalização, DeviceMotion, Wake Lock, Picture-in-Picture, Media Session, Notificações | Distância pelo GPS, força lateral nas curvas, uso como painel no suporte. |
| Segurança | CSP `script-src 'self'`, `esc()` em todo `innerHTML`, `sanitizeCfg()` nos backups | Backup importado é entrada externa; nenhum script inline ou de outro domínio. |
| Testes / CI | `node:test` + `node:vm` (sem dependências), GitHub Actions com Node 22 | Testes da decodificação de PIDs e códigos de falha sem mexer no código do navegador. |
| Nuvem opcional | Vercel Functions em `api/`, Neon Postgres, Neon Auth (código por e-mail) | Só para a conta opcional. `api/` é a única pasta com `package.json`; o front não tem. |

## Arquitetura

O app é um pipeline de telemetria local-first: transporte, fila do protocolo ELM327, agendador por demanda, série temporal em memória e telas que se inscrevem nos valores.

```mermaid
flowchart LR
  ADP["Adaptador ELM327"] -->|"bytes BLE / Serial"| T["Transporte (core.js: connectBLE, connectSerial, demo.js)"]
  T --> P["Fila do protocolo (cmd, rawCmd, settle)"]
  P --> E["Laço de leitura (engine.js: need, plan, readGroup)"]
  E --> S["Armazém + pub/sub (store.set, engineOn)"]
  S --> UI["Telas (dash, alerts, lambda, trips, health, inspect)"]
  S --> REC["Gravador de viagem (rec.js para IndexedDB)"]
  UI -->|"need / release"| E
```

A nuvem opcional fica ao lado desse pipeline: o `cloud.js` mantém uma fila de envio no IndexedDB e manda viagens terminadas, logs e relatórios para a `api/` (Vercel Functions, Neon Postgres em gru1, RLS em todas as tabelas).

**Modo ao vivo e MCP somente leitura.** No aparelho o app é tempo real (valores na memória na hora, viagem gravada no IndexedDB a cada 5 s). O botão opcional "Ao vivo" também manda para a nuvem: a cada 2 s só os valores que mudaram, um pulso a cada 15 s, e os eventos urgentes (alerta, código de falha novo, queda do adaptador, início ou fim de viagem, frenagem forte) em cerca de 300 ms. Ele desliga sozinho (fim da viagem, adaptador fora por 120 s, 4 h, cota do dia). Os agentes leem por um endpoint MCP Streamable HTTP sem estado (`POST /api/mcp`) com ferramentas só de leitura e token pessoal. Sem WebSocket nem SSE: nos planos grátis da Vercel e do Neon, pedidos curtos custam menos que conexões abertas. Nenhuma ferramenta manda comando ao carro porque o servidor não tem caminho até o adaptador. Vem desligado e fecha em caso de dúvida: precisa da `db/002_live_mcp.sql`, de `LIVE_ENABLED=1` e da conta em `LIVE_ALLOWED_USERS`.

```mermaid
flowchart LR
  E["valores do engine.js"] --> L["live.js: lotes de 2 s, urgente na hora"]
  L -->|"POST quadros (JWT)"| A["api/ na Vercel"]
  R["rec.js + fila do cloud.js (já existe)"] -->|"viagem inteira no fim"| A
  A --> D[("Neon gru1, RLS")]
  G["Claude Code ou outro agente"] -->|"POST /api/mcp, só leitura"| A
```

Desenho, contrato, migration, contas do plano grátis e fases: [docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md).

Diagramas completos (componentes, fluxos de uso, sequência de conexão + pedidos de PID, modelo de dados, máquina de estados, modo ao vivo): [docs/architecture.pt-BR.md](docs/architecture.pt-BR.md).

## Como rodar

### Pré-requisitos

- Qualquer servidor de arquivos estáticos (`python3` ou `npx serve`).
- Chrome ou Edge (computador ou Android) para Bluetooth / Serial. O modo demonstração funciona sem hardware.
- Node.js 22 só para rodar os testes (mesma versão do CI).

### Instalar e rodar

```bash
git clone https://github.com/paulpessoa/elm327-scanner.git
cd elm327-scanner
python3 -m http.server 8000      # ou: npx serve .
# abrir http://localhost:8000 no Chrome e tocar em "Modo demonstração"
```

### Variáveis de ambiente

O app não precisa de nenhuma. A API opcional em `api/` lê as próprias variáveis, listadas em `.env.example`. Sem elas, a API fica desligada e o app se comporta como antes.

### Build

O front não tem build nem dependências para instalar (a única biblioteca, driver.js, está copiada em `vendor/`). A raiz do repositório vai do jeito que está para o GitHub Pages (tem `.nojekyll`). Só `api/` tem `package.json` (o driver do Neon e o `jose`), usado pela API opcional na Vercel. Ao adicionar um arquivo JS, inclua também na lista `FILES` do `sw.js` (sem `?v`). Toda mudança publicada em arquivo do app (HTML, CSS ou JS) aumenta juntos o `CACHE` do `sw.js` e o `?v=` do CSS e dos scripts em `index.html`, `share.html` e `privacidade.html`: os dois têm sempre o mesmo número, e o `test/pages.test.js` confere. Sem o `?v`, quem já usa o app pode receber o HTML novo com CSS e JS antigos do cache do navegador.

### Testes

```bash
node --test
```

O `test/decode.test.js` carrega `js/config.js`, `js/engine.js` e `js/core.js` num contexto `vm` com um DOM falso e confere a decodificação dos PIDs do modo 01, dos códigos de falha e das linhas de resposta. O CI roda a cada push na `main` e em pull requests. O `node --test` também roda os testes da API em `test/api/` e `test/cloud.test.js`, sem `npm install`.

## Estrutura do projeto

```
.
├── index.html, app.css          # página única, todas as telas, estilos e CSP
├── manifest.webmanifest, sw.js  # instalação PWA e cache offline
├── js/
│   ├── core.js                  # transporte BLE/Serial, protocolo ELM327, tabela de PIDs, ficha, falhas, exportação
│   ├── engine.js                # laço único de leitura, vários PIDs por pedido, histórico, sensores calculados
│   ├── config.js                # configuração local e validação de tudo que é importado
│   ├── gauges.js, dash.js       # mostradores e páginas do painel
│   ├── alerts.js, lambda.js     # alertas com histerese, osciloscópio das sondas
│   ├── outside.js               # tela ligada, janela flutuante, player da tela bloqueada, notificação
│   ├── trips.js, rec.js         # viagens e estilo de direção, gravação no IndexedDB e reprodução
│   ├── health.js, explain.js    # modo simples, verificação de falhas, explicações em linguagem simples
│   ├── inspect.js               # laudo de vistoria de usado
│   ├── gps.js, motion.js        # distância pelo GPS, força lateral pelo celular
│   ├── cars.js, maint.js        # veículos, catálogo de modelos e linha de base, manutenção
│   ├── settings.js, demo.js     # consumo e backup, simulador do ELM327
│   ├── nav.js, main.js          # barra de baixo, conectar e compartilhar, inicialização
│   ├── cloud.js, account.js     # conta opcional: login, fila de envio, telas da conta
│   └── guide.js                 # guia do primeiro acesso (driver.js, em vendor/driver)
├── api/                         # API da conta opcional (Vercel Functions, Neon), ver docs/api.md
├── test/decode.test.js          # testes com node:test
└── docs/                        # imagens, VISAO.md, arquitetura, system design e design system
```

## Documentação

- [docs/architecture.pt-BR.md](docs/architecture.pt-BR.md) - componentes, fluxos, diagrama de sequência da conexão + laço AT/OBD, modelo de dados, decisões ([EN](docs/architecture.md))
- [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) - desenho do sistema, decisões e limites conhecidos (em inglês)
- [docs/api.md](docs/api.md) - contrato HTTP da API da conta opcional
- [docs/fase0.md](docs/fase0.md) - passo a passo usado para provisionar Neon e Vercel
- [docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md) - modo ao vivo e servidor MCP somente leitura (desenho, contrato, limites, fases)
- [docs/mcp.md](docs/mcp.md) - como conectar um agente
- [docs/design-system.pt-BR.md](docs/design-system.pt-BR.md) - cores, tipografia, componentes, acessibilidade ([EN](docs/design-system.md))
- [docs/VISAO.md](docs/VISAO.md) - documento de visão: padrões que o app usa, limites atuais, ideias de produto e o que já foi feito
- [CONTRIBUTING.md](CONTRIBUTING.md) - como rodar, por onde começar e regras do código
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

### Segurança e privacidade

- Nenhum dado sai do aparelho, a não ser quando o usuário escolhe exportar, perguntar a uma IA ou enviar para a conta opcional.
- As gravações das viagens (com o trajeto do GPS) ficam no IndexedDB do navegador, fora do backup, e são apagadas junto com "Apagar dados deste aparelho".
- `Content-Security-Policy` com `script-src 'self'`: nenhum script inline ou de outro domínio roda.
- Antes de a conta opcional enviar qualquer coisa, GPS e VIN vêm desmarcados. O app retira GPS e VIN que o usuário não liberou antes de enfileirar, e o servidor recusa os mesmos dados como segunda barreira, não como garantia.
- Backups importados são reconstruídos campo a campo (chaves conhecidas, números com limites, textos curtos); textos são sempre escapados ao aparecer na tela.

## Roadmap

Dos "próximos passos" do [docs/VISAO.md](docs/VISAO.md):

- [ ] Testar no carro a vistoria (motor frio e quente) e calibrar o limite de 0,35 g das curvas
- [ ] Mapa com fundo (MapLibre ou Leaflet) por baixo do trajeto gravado (primeira dependência de um serviço externo, exige mudar a CSP)
- [ ] Migrar para ES modules, começando por `rec.js`, `motion.js` e `inspect.js`
- [ ] Testes automatizados de ponta a ponta contra o simulador (Chrome sem janela no modo demonstração)
- [x] Modo ao vivo e MCP somente leitura para agentes ([docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md))
- [ ] Depois: o módulo de atenção do motorista com câmera

## Contribuir

Contribuições são bem-vindas, inclusive no **Hacktoberfest**: código, perfis de carros, textos explicativos e testes no seu carro. Não tem build, então basta clonar, rodar o servidor acima e usar o **Modo demonstração**. Para testar a conta sem a nuvem, use `node scripts/dev.mjs --stub` (qualquer e-mail, código `000000`). Comece pelas issues [`good first issue`](https://github.com/paulpessoa/elm327-scanner/labels/good%20first%20issue) e [`hacktoberfest`](https://github.com/paulpessoa/elm327-scanner/labels/hacktoberfest), leia o [guia de contribuição](CONTRIBUTING.md) ou conte como foi no seu carro com o modelo de issue [Meu carro](https://github.com/paulpessoa/elm327-scanner/issues/new?template=carro.yml).

## Licença

[MIT](LICENSE) © 2026 Paul Pessoa

## Autor

**Paul Pessoa** - Frontend Engineer, Brasil

- GitHub: [paulpessoa](https://github.com/paulpessoa)
- LinkedIn: [linkedin.com/in/paulmspessoa](https://linkedin.com/in/paulmspessoa)

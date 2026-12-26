[English](architecture.md) | **Português**

# Arquitetura

O ELM327 Scanner é uma PWA estática e local-first. O navegador conversa direto com o adaptador OBD-II ELM327, guarda uma série temporal curta na memória e salva configuração e gravações de viagem no próprio aparelho. Uma conta opcional pode enviar logs, viagens e relatórios para uma API (`api/`, Vercel e Neon Postgres). Essa API está em produção na Vercel (https://elm327-pi.vercel.app) com o Neon Postgres em gru1. Um modo ao vivo opcional e um servidor MCP somente leitura para agentes estão implementados e vêm desligados, ver a seção 7. O raciocínio por trás está no [VISAO.md](VISAO.md); este documento traduz isso em diagramas.

## 1. Contexto do sistema e componentes

```mermaid
flowchart TD
  USER["Motorista (celular no suporte ou notebook)"] --> UI["index.html + app.css (página única, 5 abas embaixo)"]

  subgraph BROWSER["Navegador (Chrome / Edge)"]
    UI --> NAV["nav.js / main.js (folha de conexão, compartilhar, rotas por hash)"]
    NAV --> CORE["core.js (transporte, protocolo ELM327, tabela de PIDs, falhas, ficha, exportação)"]
    DEMO["demo.js (ELM327 simulado + motor virtual)"] --> CORE
    CORE --> ENG["engine.js (laço único de leitura, vários PIDs por pedido, armazém, sensores calculados)"]
    ENG --> CONS["Consumidores: dash.js, gauges.js, alerts.js, lambda.js, health.js, trips.js, inspect.js, outside.js"]
    CONS -->|"need / release"| ENG
    ENG --> REC["rec.js (gravação e reprodução da viagem)"]
    CFG["config.js (cfg + sanitizeCfg)"] --> ENG
    CFG --> CONS
    GPS["gps.js (Geolocalização)"] --> ENG
    MOT["motion.js (força lateral pelo DeviceMotion)"] --> ENG
    SW["sw.js (service worker, cache com rede primeiro)"]
  end

  CORE -->|"Web Bluetooth GATT notificação/escrita"| ADP["Adaptador ELM327 (clone BLE)"]
  CORE -->|"Web Serial SPP ou USB, 38400 baud"| ADP2["Adaptador ELM327 (Bluetooth clássico / USB)"]
  ADP --> ECU["Central do carro pela tomada OBD-II (CAN, K-line, J1850)"]
  ADP2 --> ECU

  CFG --> LS[("localStorage: elm327.cfg.v1, connLast")]
  REC --> IDB[("IndexedDB: elm327-rec (trips, chunks)")]
  SW --> CACHE[("Cache Storage: elm327-vN, same N as ?v=N")]

  HOST["GitHub Pages ou Vercel (hospedagem estática)"] --> UI
  API["API opcional: api/ na Vercel + Neon"]
  AGENT["Claude Code ou outro agente"] -->|"MCP só leitura, token pessoal"| API
  UI -.->|"conta opcional, só quando o usuário envia"| API
  FONTS["Google Fonts (Chakra Petch)"] --> UI
  CORE -.->|"compartilhar por escolha do usuário: área de transferência, Web Share ou link com a pergunta"| AI["ChatGPT / Claude / Gemini"]
  CONS -->|"Wake Lock, Picture-in-Picture, Media Session, Notificações"| OS["Sistema do celular (tela bloqueada, janela flutuante)"]
```

Sem conta nenhum dado é enviado e não existe login nem analytics. No GitHub Pages o único tráfego de saída é carregar a página e a fonte, e o que o usuário decide compartilhar. Onde a API é servida (Vercel ou `scripts/dev.mjs`), o app também consulta `/api/health` ao abrir (e `/api/auth/get-session` se a API estiver ligada), para saber se pode oferecer a conta; essas chamadas não levam logs, viagens nem relatórios. Com conta, o usuário também pode enviar logs, viagens e relatórios para a API, depois do termo de consentimento.

### Camadas (do `VISAO.md`)

| Camada | Onde | Responsabilidade |
|---|---|---|
| 1. Transporte | `core.js` `connectBLE()`, `connectSerial()`, `demo.js` `connectDemo()` | Mesma interface `{ send, onData, close }` para BLE, Serial e simulador (padrão Adapter). |
| 2. Protocolo | `core.js` `cmd()`, `rawCmd()`, `onData()`, `settle()` | Fila serial de comandos (o ELM é half-duplex), enquadramento pelo prompt `>`, ressincronização depois de timeout. |
| 3. Agendador | `engine.js` `need()`, `release()`, `plan()`, `readGroup()` | Polling por demanda: só os PIDs que alguma tela pede; chaves rápidas em toda volta, lentas em rodízio; até 6 PIDs por pedido em CAN. |
| 4. Armazém | `engine.js` `store`, `emit('value')` | Série temporal em memória (janela de 15 min, busca binária em `since()`) e pub/sub. |
| 5. Consumidores | painel, alertas, sondas, viagens, saúde, vistoria, gravador | Escutam com `engineOn()` e pedem dados com `need()`; nunca falam direto com o adaptador. |

## 2. Principais fluxos de uso

### 2.1 Conectar e acompanhar o carro

```mermaid
flowchart TD
  A["Tocar em Conectar"] --> B{"Escolher conexão"}
  B -->|"BLE"| C["navigator.bluetooth.requestDevice"]
  B -->|"Bluetooth clássico / USB"| D["navigator.serial.requestPort"]
  B -->|"Demonstração"| E["connectDemo()"]
  C --> F["Conexão GATT, até 3 tentativas"]
  F --> G["Escolhe características de notificação + escrita"]
  D --> H["port.open a 38400 baud"]
  G --> I["initELM: ATZ, ATE0, ATL0, ATS0, ATH0, ATSP0, ATI"]
  H --> I
  E --> I
  I --> J["Lê a tensão da bateria (ATRV)"]
  J --> K["Evento: connected"]
  K --> L{"Modo simples?"}
  L -->|"Sim"| M["Veredito + 4 cartões (água, bateria, km/L agora, média)"]
  L -->|"Não"| N["Páginas do painel personalizado"]
  K --> O["healthCheck depois de 800 ms: luz de injeção, códigos armazenados e pendentes"]
  K --> P["Começa a viagem (carro real, modo automático)"]
```

### 2.2 Códigos de falha: ler, explicar, apagar

```mermaid
flowchart TD
  A["Aba Falhas: Verificar falhas"] --> B["loadPids: detecta o protocolo uma vez"]
  B --> C["Modo 03: códigos armazenados"]
  C --> D["Modo 07: códigos pendentes"]
  D --> E["Modo 0A: códigos permanentes (opcional)"]
  E --> F["decodeDTC: pares de bytes viram códigos P/C/B/U"]
  F --> G["dtcPlain: texto simples + gravidade"]
  G --> H{"Tem código?"}
  H -->|"Não"| I["Nenhuma falha encontrada"]
  H -->|"Sim"| J["Lista agrupada com link de pesquisa"]
  J --> K{"Usuário toca em Apagar?"}
  K -->|"Confirma a caixa"| L["Modo 04: apaga códigos e monitores"]
  K -->|"Cancela"| J
  A --> M["Monitores: bits de prontidão do PID 0101"]
  A --> N["Congelamento: modo 02"]
```

### 2.3 Vistoria de usado

```mermaid
flowchart TD
  A["Ferramentas: Vistoria de usado"] --> B["loadPids"]
  B -->|"Sem resposta"| X["Pede para pôr a chave em ON"]
  B --> C["Luz de injeção + monitores (0101)"]
  C --> D["Códigos 03, 07, 0A"]
  D --> E["Contadores desde a limpeza: PIDs 30, 31, 4E, 21"]
  E --> F["Chassi (0902) e hodômetro da central se houver"]
  F --> G["need vistoria: 20 s de marcha lenta (RPM, água, ajustes, ATRV)"]
  G --> H["inspJudge: regras puras, sem I/O"]
  H --> I["Laudo com achados ok / atenção / grave"]
  I --> J["Imprimir em PDF (@media print mostra só o laudo)"]
```

### 2.4 Ciclo da viagem, gravação e reprodução

```mermaid
flowchart TD
  A["Evento: connected"] --> B{"Viagem automática ligada e não é demonstração?"}
  B -->|"Não"| Z["Sem viagem (no modo demonstração dá para começar à mão)"]
  B -->|"Sim"| C["runStart: need viagem (0D, 0C, 05, c:lph, A6, 31)"]
  C --> D["Evento: runstart"]
  D --> E["rec.js: junta tempo, chave, valor e grava no IndexedDB a cada 5 s"]
  C --> F["Conta aceleração, frenagem e curva fortes: evento drive"]
  F --> E
  C --> G{"Desconectou"}
  G -->|"Conexão caiu, carro real"| H["Prazo de 3 min"]
  H -->|"Mesmo carro volta"| C
  H -->|"Tempo esgotado ou outro carro"| I["runEnd"]
  G -->|"Usuário tocou em Desconectar"| I
  I --> J{"Pelo menos 0,3 km ou mais de 2 min?"}
  J -->|"Sim"| K["Salva o resumo em cfg.runs e mantém a gravação"]
  J -->|"Não"| L["Descarta resumo e gravação"]
  K --> M["Limpeza: guarda gravações das últimas 30 viagens"]
  K --> N["Rever: a gravação vira uma fonte com a cara do store para os mesmos mostradores"]
```

## 3. Sequência: conexão, inicialização do ELM327 e o laço de pedidos AT/OBD

É o fluxo técnico central. Todo comando, de qualquer tela, passa pela mesma fila de promessas, porque o ELM327 processa um comando por vez e marca o fim de cada resposta com o prompt `>`.

```mermaid
sequenceDiagram
  autonumber
  actor U as Usuário
  participant NAV as nav.js
  participant CORE as core.js
  participant T as Transporte BLE ou Serial
  participant ELM as ELM327
  participant ECU as Central do carro
  participant ENG as engine.js
  participant UI as Telas

  U->>NAV: Toca em Conectar e escolhe BLE
  NAV->>CORE: connect(connectBLE) ainda dentro do toque
  CORE->>T: requestDevice acceptAllDevices, optionalServices FFE0, FFF0, 18F0, AE30
  T-->>CORE: aparelho escolhido pelo usuário
  loop até 3 tentativas
    CORE->>T: gatt.connect e depois getPrimaryServices
  end
  CORE->>T: escolhe característica de notificação + escrita, startNotifications
  CORE->>T: link.onData(onData)

  Note over CORE,ELM: Cada cmd() espera o anterior, escreve o comando mais CR em pedaços de 20 bytes e acumula as notificações até o prompt
  CORE->>ELM: ATZ (reset, timeout de 5 s)
  ELM-->>CORE: ELM327 v1.5
  CORE->>ELM: ATE0, ATL0, ATS0, ATH0 (sem eco, sem espaços, sem cabeçalhos)
  ELM-->>CORE: OK
  CORE->>ELM: ATSP0 (protocolo automático)
  CORE->>ELM: ATI
  ELM-->>CORE: versão do adaptador
  CORE->>ELM: ATRV
  ELM-->>CORE: tensão da bateria
  CORE-->>UI: evento connected

  UI->>ENG: need(painel, chaves) e need(simples, chaves)
  ENG->>CORE: loadPids (uma detecção por vez, as outras esperam)
  CORE->>ELM: 0100 (timeout de 15 s enquanto o ELM procura)
  ELM->>ECU: inicia o barramento e pergunta
  ECU-->>ELM: 41 00 mapa de bits
  ELM-->>CORE: SEARCHING e depois 4100BE3EB811
  opt NO DATA (a central aceitou a conexão, mas não respondeu a tempo)
    CORE->>ELM: ATSTFF e o mesmo pedido de novo, sem trocar de protocolo
  end
  alt busca automática falha
    loop protocolos 6, 5, 4, 3, 7, 8, 9 (o que a central aceitou vai primeiro)
      CORE->>ELM: 5,5 s de silêncio (linha K), ATSPn e depois 0100 (8 s)
    end
    Note over ENG,CORE: Não achou: lê só a tensão e procura de novo a cada 10 s
  end
  CORE->>ELM: ATDPN
  ELM-->>CORE: A6 (CAN 11 bit 500k)
  CORE->>ELM: 0120, 0140 ... enquanto o bit 0x20 indicar que tem mais
  ELM-->>CORE: mapas de PIDs suportados

  loop enquanto conectado e alguma tela pedir dados
    ENG->>ENG: plan() separa chaves rápidas (sondas) e lentas (rodízio)
    alt CAN e vários PIDs aceitos
      ENG->>CORE: cmd 010C0D050B0414 (até 6 PIDs)
      CORE->>ELM: 010C0D050B0414
      ELM->>ECU: um pedido
      ECU-->>ELM: resposta em vários quadros
      ELM-->>CORE: 0:41 0C ... 1: ... 2: ...
      CORE-->>ENG: linhas
      ENG->>ENG: parseMulti com a tabela LEN, setPid em cada um
    else K-line ou adaptador recusa vários PIDs
      ENG->>CORE: cmd 010C (um PID por pedido)
      CORE->>ELM: 010C
      ELM-->>CORE: 410C1AF8
      ENG->>ENG: fmtPid decodifica para 1726 rpm
    end
    opt ATRV pedido e passaram 2 s
      ENG->>CORE: cmd ATRV
    end
    ENG->>ENG: calcUpdate (MAF ou speed-density, L/h, km/L, viagem)
    ENG-->>UI: emit value para cada chave
    alt PID falha 3 vezes
      ENG->>ENG: markDead, deixa de pedir
    end
    opt 3 pedidos seguidos sem nenhum valor
      ENG->>CORE: 0100 (o carro ainda está aí? se não, volta para a busca)
    end
  end

  opt um comando estoura o tempo
    CORE->>CORE: marca late, o próximo cmd() roda settle() antes e espera até 5 s pelo prompt que faltou
  end
```

Por que o `settle()` importa: se um comando estoura o tempo enquanto o ELM ainda está ocupado (procurando o protocolo, por exemplo), mandar o próximo interrompe o atual e a resposta atrasada seria lida como a do comando seguinte, deixando todas as respostas trocadas dali em diante. O `settle()` espera esse prompt pendente antes.

## 4. Modelo de dados

Não existe schema de banco; o modelo é o formato do `cfg` (validado por `sanitizeCfg()` em `config.js`) no `localStorage`, mais dois object stores do IndexedDB criados em `rec.js`.

```mermaid
erDiagram
  CONFIG ||--o{ PROFILE : "veiculos"
  CONFIG ||--|| VEHICLE : "ajustes do veiculo ativo"
  CONFIG ||--o{ PAGE : "paginas do painel"
  PAGE ||--o{ WIDGET : "contem"
  CONFIG ||--o{ ALERT : "por chave de sensor"
  CONFIG ||--|| TRIP_COUNTERS : "hodometros da viagem atual"
  CONFIG ||--o{ RUN : "historico de viagens, max 300"
  CONFIG ||--o{ FILL : "abastecimentos"
  CONFIG ||--o{ MAINT : "por carro"
  MAINT ||--o{ MAINT_ITEM : "itens"
  CONFIG ||--o{ BASELINE : "por carro"
  RUN ||--o| TRIP_REC : "t0 igual a id"
  TRIP_REC ||--o{ CHUNK : "pedacos de 5 s"

  CONFIG {
    string storageKey "elm327.cfg.v1"
    int v
    int page
    bool simple
    string_array dtcKnown
  }
  PROFILE {
    string id PK
    string model "chave do catalogo ou vazio"
    string name
    object data "vehicle, alerts, trip dos carros inativos"
  }
  VEHICLE {
    float disp "litros"
    int ve "eficiencia volumetrica"
    string fuel "gas, eth, mix, diesel"
    int ethanol
    float price
    int corr "calibracao em porcento"
    string dist "obd ou gps"
    string car FK
  }
  PAGE {
    string name
  }
  WIDGET {
    string id PK
    string k "chave do sensor, ex p0C, atrv, c:kml"
    string type "dial, arc, digital, hbar, vbar, graph"
    int w
    int h
    string color
    int win "segundos de historico"
  }
  ALERT {
    string key PK
    bool on
    float min
    float max
  }
  TRIP_COUNTERS {
    float kmObd
    float kmGps
    float L
    int since
  }
  RUN {
    int t0 PK
    int t1
    float km
    float L
    int acc
    int brk
    int crv
    string car FK
    bool sim
  }
  FILL {
    int t
    int odo
    float L
    float price
    string fuel
    bool full
    string car FK
  }
  MAINT {
    string car PK
    int odoKm
  }
  MAINT_ITEM {
    string id PK
    string name
    int every
    int last
  }
  BASELINE {
    string car PK
    object v "chave para min, media, max, n"
  }
  TRIP_REC {
    int id PK
    int t0
    int t1
    string car
    bool sim
    int n
    string_array keys
  }
  CHUNK {
    int trip PK
    int seq PK
    array s "linhas de tempo, chave, valor"
  }
```

As chaves de sensor seguem um padrão único no app: `pXX` para PIDs do modo 01, `atrv` para a tensão do adaptador, `c:...` para valores calculados, `g:pos` para posições do GPS e `e:...` para eventos de direção nas gravações.

## 5. Máquinas de estado

### Conexão

```mermaid
stateDiagram-v2
  [*] --> Disconnected
  Disconnected --> Connecting : usuario escolhe BLE, Serial ou Demo
  Connecting --> Disconnected : lista cancelada ou erro GATT
  Connecting --> Connected : link aberto e initELM feito
  Connected --> Disconnected : usuario toca em Desconectar
  Connected --> Lost : gattserverdisconnected ou fim da leitura serial
  Lost --> Disconnected : disconnect com a marca lost
```

A bolinha de status no topo acompanha isso: vermelha desconectado, `busy` (âmbar) conectando, `on` (verde) conectado.

### Viagem (`trips.js`)

```mermaid
stateDiagram-v2
  [*] --> NoTrip
  NoTrip --> Running : conectou, viagem automatica, nao e demo
  Running --> Grace : conexao caiu num carro real
  Grace --> Running : mesmo carro volta em ate 3 min
  Grace --> Ended : tempo esgotado ou outro carro
  Running --> Ended : desconectou pelo botao
  Ended --> NoTrip : resumo salvo ou descartado
```

### Alerta de sensor (atraso + histerese, `alerts.js`)

```mermaid
stateDiagram-v2
  [*] --> Normal
  Normal --> OutOfRange : valor abaixo do min ou acima do max
  OutOfRange --> Normal : voltou antes do atraso
  OutOfRange --> Fired : continua fora depois do atraso
  Fired --> Normal : voltou com folga de 1,5 porcento da escala
  Fired --> Fired : som, vibracao, notificacao
```

## 6. Decisões técnicas e trade-offs

- **Um laço de leitura para o app inteiro (`engine.js`).** As telas declaram o que querem com `need(nome, chaves, chavesRápidas)` e liberam com `release(nome)`; o laço lê a união. Assim o ELM327 half-duplex nunca recebe comandos embaralhados e as sondas lambda ganham prioridade. Trade-off: todo recurso novo precisa passar pelo agendador em vez de chamar o adaptador direto (regra escrita no `CONTRIBUTING.md`).
- **Fila de promessas + enquadramento pelo prompt + `settle()` (`core.js`).** `cmd()` encadeia cada comando em `queue`; `onData()` só resolve no `>`; depois de um timeout o próximo comando espera o prompt atrasado. Trade-off: um adaptador lento segura tudo atrás dele, mas as respostas nunca ficam trocadas.
- **Vários PIDs por pedido em CAN, com fallback automático.** Até 6 PIDs num pedido `01`, separados pela tabela de tamanhos `LEN` em `parseMulti()`. Se a primeira tentativa falha, `engine.multi = false` e o laço lê um PID por vez. Um PID que falha 3 vezes sai da lista (circuit breaker simples). O README registra cerca de 50 leituras/s no simulador; adaptadores BLE reais são descritos como mais lentos.
- **Detecção automática do protocolo e depois força bruta.** `ATSP0` com janela de 15 s e depois `ATSP6, 5, 4, 3, 7, 8, 9` um a um, porque muitos clones falham no automático. `NO DATA` quer dizer protocolo certo e central lenta, então o app insiste nele antes de trocar; na linha K, espera 5,5 s de silêncio antes de abrir de novo (a central só encerra a sessão anterior depois de 5 s). Uma falha não fica guardada: `state.pids` continua `null` e o motor tenta de novo a cada 10 s. `loadPids()` permite só uma detecção por vez: duas em paralelo misturariam `ATSP0` e `0100` na fila.
- **BLE robusto para clones baratos.** Pares conhecidos de serviço/característica (`FFE0/FFE1`, `FFF0/FFF1+FFF2`, `18F0`, um UUID de fabricante), heurística para os desconhecidos, até 3 tentativas de GATT (alguns Samsung falham na primeira), escrita em pedaços de 20 bytes e troca entre escrita com/sem resposta quando o clone anuncia errado.
- **Simulador no nível do transporte (`demo.js`).** O ELM falso responde às mesmas strings AT e OBD, com formato CAN de vários quadros e latência realista, então o parser, o agendador e todas as telas rodam sem carro. Trade-off: só simula CAN 11 bit, então problemas de tempo da K-line só aparecem no carro.
- **Sem framework, sem build, scripts globais.** Rápido para começar e contribuir, publicável como arquivos estáticos. Trade-off assumido no `VISAO.md`: a ordem no `index.html` importa e tudo divide o escopo global; migrar para ES modules está no roadmap.
- **Armazenamento local-first.** Configuração no `localStorage` (pequeno, síncrono, validado a cada carga e importação); gravações no IndexedDB em formato longo `[t, chave, valor]`, para carros com PIDs diferentes dividirem o mesmo formato. As gravações ficam fora do backup pelo tamanho e porque o trajeto do GPS é dado pessoal.
- **Reprodução por injeção de dependência.** A gravação vira uma fonte com a mesma interface `get` / `since` do `store`, então `gaugeState()` e `renderGauge()` desenham o replay sem código novo.
- **Segurança num app estático.** CSP `script-src 'self'`, `esc()` antes de qualquer `innerHTML` e `sanitizeCfg()` reconstruindo backups importados campo a campo, com números limitados e chaves conhecidas.
- **Testes sem mexer no app.** O `test/decode.test.js` carrega os scripts do navegador num `node:vm` com um DOM falso feito com Proxy, então a decodificação tem teste unitário sem nenhuma dependência. O `test/car.test.js` liga o protocolo e o motor de leitura a um carro falso (`test/fake-car.js`) com central lenta, linha K e chave desligada, num relógio 100× mais rápido. Trade-off: interface e transporte ainda não têm teste automatizado.

## 7. Modo ao vivo e MCP somente leitura

Desenho, contrato, migration, contas do plano grátis e fases: [ao-vivo-mcp.md](ao-vivo-mcp.md). O código está em `js/live.js`, `js/agent.js`, `api/_lib/live.js`, `api/_lib/mcp.js`, `api/_lib/mcp-tools.js`, `api/_lib/tokens.js` e `db/002_live_mcp.sql`; o contrato é o [api.md](api.md). Vem desligado e fecha em caso de dúvida: o servidor precisa de `LIVE_ENABLED=1` e da conta em `LIVE_ALLOWED_USERS`, com a migration aplicada.

```mermaid
sequenceDiagram
  participant ENG as engine.js (celular)
  participant LIVE as live.js
  participant API as api/ na Vercel
  participant DB as Neon gru1
  participant AG as Agente (cliente MCP)
  ENG->>LIVE: eventos de valor (em memória, na hora)
  Note over LIVE: a cada 2 s: último valor de cada chave que mudou
  LIVE->>API: POST /api/live/sessions/:id/frames (JWT)
  API->>DB: uma transação: limite, quadro, estado atual
  ENG->>LIVE: drive / alerta / DTC novo / adaptador caiu
  LIVE->>API: quadro urgente na hora (agrupado em 300 ms)
  AG->>API: POST /api/mcp tools/call get_live_status (token pessoal)
  API->>DB: lê estado e eventos com RLS
  API-->>AG: resultado estruturado, GPS só se termo e token permitirem
  Note over AG,API: nenhuma ferramenta escreve, e o servidor não tem caminho até o adaptador
```

- Duas trilhas de propósito: o ao vivo é o "agora" (melhor esforço, quadros guardados 48 h depois da sessão); a viagem em resolução total continua indo pela fila que já existe quando a viagem termina.
- O ao vivo só liga pelo usuário (botão "Ao vivo") e desliga sozinho (fim da viagem, adaptador fora por 120 s, 4 h, cota do dia de 240 min por usuário e 600 no total, erros seguidos). Uma sessão por usuário; reabrir a mesma viagem continua do `lastSeq`.
- Sem WebSocket, SSE nem Neon Realtime na v1: a Vercel Hobby cobra os 2 GB fixos de memória enquanto um pedido está aberto e corta aos 300 s; o Neon Realtime não existe em gru1 e recusa tabelas com RLS.
- Tabelas novas (`db/002_live_mcp.sql`): `live_session`, `live_frame`, `live_event`, `live_usage`, `agent_token`, todas com RLS forçada. O token é procurado pelo contexto `app.token_hash()`, o mesmo padrão dos links.

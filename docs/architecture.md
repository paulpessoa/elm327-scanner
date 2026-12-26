**English** | [Português](architecture.pt-BR.md)

# Architecture

ELM327 Scanner is a static, local-first PWA. The browser talks directly to an ELM327 OBD-II adapter, keeps a short time series in memory and persists configuration and trip recordings on the device. An optional account can send logs, trips and reports to an API (`api/`, Vercel and Neon Postgres). That API runs in production on Vercel (https://elm327-pi.vercel.app) with Neon Postgres in gru1. An opt-in live mode and a read-only MCP server for agents are implemented and off by default, see section 7. The design rationale (in Portuguese) is in [VISAO.md](VISAO.md); this document maps it to diagrams.

## 1. System context and components

```mermaid
flowchart TD
  USER["Driver (phone in car mount or laptop)"] --> UI["index.html + app.css (single page, 5 bottom tabs)"]

  subgraph BROWSER["Browser (Chrome / Edge)"]
    UI --> NAV["nav.js / main.js (connect sheet, share, hash routing)"]
    NAV --> CORE["core.js (transport, ELM327 protocol, PID table, DTCs, info sheet, export)"]
    DEMO["demo.js (simulated ELM327 + virtual engine)"] --> CORE
    CORE --> ENG["engine.js (single read loop, multi-PID batching, store, calculated sensors)"]
    ENG --> CONS["Consumers: dash.js, gauges.js, alerts.js, lambda.js, health.js, trips.js, inspect.js, outside.js"]
    CONS -->|"need / release"| ENG
    ENG --> REC["rec.js (trip recorder and replay)"]
    CFG["config.js (cfg + sanitizeCfg)"] --> ENG
    CFG --> CONS
    GPS["gps.js (Geolocation)"] --> ENG
    MOT["motion.js (DeviceMotion lateral g)"] --> ENG
    SW["sw.js (service worker, network-first cache)"]
  end

  CORE -->|"Web Bluetooth GATT notify/write"| ADP["ELM327 adapter (BLE clone)"]
  CORE -->|"Web Serial SPP or USB, 38400 baud"| ADP2["ELM327 adapter (classic BT / USB)"]
  ADP --> ECU["Car ECU via OBD-II port (CAN, K-line, J1850)"]
  ADP2 --> ECU

  CFG --> LS[("localStorage: elm327.cfg.v1, connLast")]
  REC --> IDB[("IndexedDB: elm327-rec (trips, chunks)")]
  SW --> CACHE[("Cache Storage: elm327-vN, same N as ?v=N")]

  HOST["GitHub Pages or Vercel (static hosting)"] --> UI
  API["Optional API: api/ on Vercel + Neon"]
  AGENT["Claude Code or other agent"] -->|"read-only MCP, personal token"| API
  UI -.->|"optional account, only when the user sends"| API
  FONTS["Google Fonts (Chakra Petch)"] --> UI
  CORE -.->|"user-initiated share: clipboard, Web Share or link with prompt"| AI["ChatGPT / Claude / Gemini"]
  CONS -->|"Wake Lock, Picture-in-Picture, Media Session, Notifications"| OS["Phone OS surfaces (lock screen, floating window)"]
```

Without an account no data is sent and there is no login or analytics. On GitHub Pages the only outbound traffic is loading the page and font, and whatever the user explicitly shares. Where the API is served (Vercel or `scripts/dev.mjs`), the app also asks `/api/health` at startup (and `/api/auth/get-session` if the API is on) to know whether the account can be offered; these calls carry no logs, trips or reports. With an account, the user can also send logs, trips and reports to the API, after the consent step.

### Layers (from `VISAO.md`)

| Layer | Where | Responsibility |
|---|---|---|
| 1. Transport | `core.js` `connectBLE()`, `connectSerial()`, `demo.js` `connectDemo()` | Same `{ send, onData, close }` interface for BLE, Serial and the simulator (adapter pattern). |
| 2. Protocol | `core.js` `cmd()`, `rawCmd()`, `onData()`, `settle()` | Serial command queue (ELM is half-duplex), framing on the `>` prompt, resync after timeouts. |
| 3. Scheduler | `engine.js` `need()`, `release()`, `plan()`, `readGroup()` | Demand-driven polling: only PIDs some screen needs; fast keys every lap, slow keys round-robin; up to 6 PIDs per request on CAN. |
| 4. Store | `engine.js` `store`, `emit('value')` | In-memory time series (15 min window, binary search in `since()`) plus pub/sub. |
| 5. Consumers | dashboard, alerts, lambda, trips, health, inspection, recorder | Subscribe with `engineOn()` and request data with `need()`; they never talk to the adapter directly. |

## 2. Main user flows

### 2.1 Connect and watch the car

```mermaid
flowchart TD
  A["Tap Conectar"] --> B{"Pick connection"}
  B -->|"BLE"| C["navigator.bluetooth.requestDevice"]
  B -->|"Classic BT / USB"| D["navigator.serial.requestPort"]
  B -->|"Demo"| E["connectDemo()"]
  C --> F["GATT connect, up to 3 attempts"]
  F --> G["Pick notify + write characteristics"]
  D --> H["port.open at 38400 baud"]
  G --> I["initELM: ATZ, ATE0, ATL0, ATS0, ATH0, ATSP0, ATI"]
  H --> I
  E --> I
  I --> J["Read battery voltage (ATRV)"]
  J --> K["Event: connected"]
  K --> L{"Simple mode?"}
  L -->|"Yes"| M["Verdict + 4 cards (coolant, battery, km/L now, trip average)"]
  L -->|"No"| N["Custom dashboard pages"]
  K --> O["healthCheck after 800 ms: MIL, stored and pending codes"]
  K --> P["Trip starts (real car, auto mode)"]
```

### 2.2 Fault codes: read, explain, clear

```mermaid
flowchart TD
  A["Faults tab: Verificar falhas"] --> B["loadPids: detect protocol once"]
  B --> C["Mode 03: stored codes"]
  C --> D["Mode 07: pending codes"]
  D --> E["Mode 0A: permanent codes (optional)"]
  E --> F["decodeDTC: byte pairs to P/C/B/U codes"]
  F --> G["dtcPlain: plain-language text + severity"]
  G --> H{"Any codes?"}
  H -->|"No"| I["Nenhuma falha encontrada"]
  H -->|"Yes"| J["Grouped list with search link"]
  J --> K{"User taps Apagar?"}
  K -->|"Confirms dialog"| L["Mode 04: clear codes and monitors"]
  K -->|"Cancels"| J
  A --> M["Monitors: PID 0101 readiness bits"]
  A --> N["Freeze frame: mode 02"]
```

### 2.3 Used-car inspection

```mermaid
flowchart TD
  A["Tools: Vistoria de usado"] --> B["loadPids"]
  B -->|"No answer"| X["Ask user to turn key to ON"]
  B --> C["MIL + readiness monitors (0101)"]
  C --> D["Codes 03, 07, 0A"]
  D --> E["Since-clear counters: PIDs 30, 31, 4E, 21"]
  E --> F["VIN (0902) and ECU odometer if supported"]
  F --> G["need vistoria: 20 s of idle readings (RPM, coolant, trims, ATRV)"]
  G --> H["inspJudge: pure rules, no I/O"]
  H --> I["Report with ok / warn / bad findings"]
  I --> J["Print to PDF (@media print shows only the report)"]
```

### 2.4 Trip lifecycle, recording and replay

```mermaid
flowchart TD
  A["Event: connected"] --> B{"Auto trips on and not Demo?"}
  B -->|"No"| Z["No trip (can start manually in demo)"]
  B -->|"Yes"| C["runStart: need viagem (0D, 0C, 05, c:lph, A6, 31)"]
  C --> D["Event: runstart"]
  D --> E["rec.js: buffer t, key, value and flush to IndexedDB every 5 s"]
  C --> F["Count hard acceleration, braking, cornering: event drive"]
  F --> E
  C --> G{"Disconnected"}
  G -->|"Link lost, real car"| H["Grace window 3 min"]
  H -->|"Same car reconnects"| C
  H -->|"Timeout or other car"| I["runEnd"]
  G -->|"User tapped Desconectar"| I
  I --> J{"km at least 0.3 or longer than 2 min?"}
  J -->|"Yes"| K["Save summary in cfg.runs, keep recording"]
  J -->|"No"| L["Discard summary and recording"]
  K --> M["Prune: keep recordings of last 30 trips"]
  K --> N["Replay: recording becomes a store-like source for the same gauges"]
```

## 3. Sequence: connect, ELM327 init and the AT/OBD PID request loop

This is the core technical flow. Every command, from any screen, goes through the same promise queue, because the ELM327 processes one command at a time and marks the end of each answer with the `>` prompt.

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant NAV as nav.js
  participant CORE as core.js
  participant T as Transport BLE or Serial
  participant ELM as ELM327
  participant ECU as Car ECU
  participant ENG as engine.js
  participant UI as Screens

  U->>NAV: Tap Conectar and pick BLE
  NAV->>CORE: connect(connectBLE) inside the user gesture
  CORE->>T: requestDevice acceptAllDevices, optionalServices FFE0, FFF0, 18F0, AE30
  T-->>CORE: device chosen by user
  loop up to 3 attempts
    CORE->>T: gatt.connect then getPrimaryServices
  end
  CORE->>T: pick notify + write characteristic, startNotifications
  CORE->>T: link.onData(onData)

  Note over CORE,ELM: Each cmd() waits for the previous one, writes the command plus CR in 20-byte chunks and buffers notifications until the prompt
  CORE->>ELM: ATZ (reset, 5 s timeout)
  ELM-->>CORE: ELM327 v1.5
  CORE->>ELM: ATE0, ATL0, ATS0, ATH0 (no echo, no spaces, no headers)
  ELM-->>CORE: OK
  CORE->>ELM: ATSP0 (automatic protocol)
  CORE->>ELM: ATI
  ELM-->>CORE: adapter version
  CORE->>ELM: ATRV
  ELM-->>CORE: battery voltage
  CORE-->>UI: event connected

  UI->>ENG: need(painel, keys) and need(simples, keys)
  ENG->>CORE: loadPids (single job, others wait)
  CORE->>ELM: 0100 (15 s timeout while ELM searches)
  ELM->>ECU: bus init and request
  ECU-->>ELM: 41 00 bitmap
  ELM-->>CORE: SEARCHING then 4100BE3EB811
  opt NO DATA (the ECU accepted the connection but did not answer in time)
    CORE->>ELM: ATSTFF and the same request again, on the same protocol
  end
  alt automatic search fails
    loop protocols 6, 5, 4, 3, 7, 8, 9 (the one the ECU accepted goes first)
      CORE->>ELM: 5.5 s of silence (K-line), ATSPn then 0100 (8 s)
    end
    Note over ENG,CORE: Not found: reads only the voltage and searches again every 10 s
  end
  CORE->>ELM: ATDPN
  ELM-->>CORE: A6 (CAN 11 bit 500k)
  CORE->>ELM: 0120, 0140 ... while bit 0x20 says more
  ELM-->>CORE: supported PID bitmaps

  loop while connected and some screen needs data
    ENG->>ENG: plan() splits fast keys (lambda) and slow keys (round-robin)
    alt CAN and multi-PID accepted
      ENG->>CORE: cmd 010C0D050B0414 (up to 6 PIDs)
      CORE->>ELM: 010C0D050B0414
      ELM->>ECU: one request
      ECU-->>ELM: multi-frame answer
      ELM-->>CORE: 0:41 0C ... 1: ... 2: ...
      CORE-->>ENG: lines
      ENG->>ENG: parseMulti using LEN table, setPid for each
    else K-line or adapter refuses multi
      ENG->>CORE: cmd 010C (one PID per request)
      CORE->>ELM: 010C
      ELM-->>CORE: 410C1AF8
      ENG->>ENG: fmtPid decodes to 1726 rpm
    end
    opt ATRV wanted and 2 s elapsed
      ENG->>CORE: cmd ATRV
    end
    ENG->>ENG: calcUpdate (MAF or speed-density, L/h, km/L, trip)
    ENG-->>UI: emit value for each key
    alt PID fails 3 times
      ENG->>ENG: markDead, stop asking for it
    end
  end

  opt a command times out
    CORE->>CORE: mark late, next cmd() first runs settle() and waits up to 5 s for the missing prompt
  end
```

Why `settle()` matters: if a command times out while the ELM is still busy (for example still searching the protocol), sending the next command would interrupt it and the late answer would be read as the reply to the following command, shifting every answer from then on. `settle()` drains that pending prompt first.

## 4. Data model

There is no database schema; the model is the shape of `cfg` (validated by `sanitizeCfg()` in `config.js`) in `localStorage`, plus two IndexedDB object stores from `rec.js`.

```mermaid
erDiagram
  CONFIG ||--o{ PROFILE : "vehicles"
  CONFIG ||--|| VEHICLE : "active vehicle settings"
  CONFIG ||--o{ PAGE : "dashboard pages"
  PAGE ||--o{ WIDGET : "contains"
  CONFIG ||--o{ ALERT : "per sensor key"
  CONFIG ||--|| TRIP_COUNTERS : "current trip odometers"
  CONFIG ||--o{ RUN : "trip history, max 300"
  CONFIG ||--o{ FILL : "fill-ups"
  CONFIG ||--o{ MAINT : "per car"
  MAINT ||--o{ MAINT_ITEM : "items"
  CONFIG ||--o{ BASELINE : "per car"
  RUN ||--o| TRIP_REC : "t0 equals id"
  TRIP_REC ||--o{ CHUNK : "5 s chunks"

  CONFIG {
    string storageKey "elm327.cfg.v1"
    int v
    int page
    bool simple
    string_array dtcKnown
  }
  PROFILE {
    string id PK
    string model "catalog key or empty"
    string name
    object data "vehicle, alerts, trip of inactive cars"
  }
  VEHICLE {
    float disp "liters"
    int ve "volumetric efficiency"
    string fuel "gas, eth, mix, diesel"
    int ethanol
    float price
    int corr "calibration percent"
    string dist "obd or gps"
    string car FK
  }
  PAGE {
    string name
  }
  WIDGET {
    string id PK
    string k "sensor key like p0C, atrv, c:kml"
    string type "dial, arc, digital, hbar, vbar, graph"
    int w
    int h
    string color
    int win "history seconds"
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
    object v "key to min, avg, max, n"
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
    array s "rows of time, key, value"
  }
```

Sensor keys follow one naming scheme across the app: `pXX` for mode 01 PIDs, `atrv` for adapter voltage, `c:...` for calculated values, `g:pos` for GPS fixes and `e:...` for driving events in recordings.

## 5. State machines

### Connection

```mermaid
stateDiagram-v2
  [*] --> Disconnected
  Disconnected --> Connecting : user picks BLE, Serial or Demo
  Connecting --> Disconnected : picker cancelled or GATT error
  Connecting --> Connected : link open and initELM done
  Connected --> Disconnected : user taps Desconectar
  Connected --> Lost : gattserverdisconnected or serial read ends
  Lost --> Disconnected : disconnect with lost flag
```

The status dot in the header mirrors this: red when disconnected, `busy` (amber) while connecting, `on` (green) when connected.

### Trip (`trips.js`)

```mermaid
stateDiagram-v2
  [*] --> NoTrip
  NoTrip --> Running : connected, auto trips on, not Demo
  Running --> Grace : link lost on a real car
  Grace --> Running : same car back within 3 min
  Grace --> Ended : timeout or other car
  Running --> Ended : manual disconnect
  Ended --> NoTrip : summary kept or discarded
```

### Sensor alert (debounce + hysteresis, `alerts.js`)

```mermaid
stateDiagram-v2
  [*] --> Normal
  Normal --> OutOfRange : value below min or above max
  OutOfRange --> Normal : back in range before the delay
  OutOfRange --> Fired : still out after delay seconds
  Fired --> Normal : back inside by 1.5 percent of scale
  Fired --> Fired : sound, vibration, notification
```

## 6. Key technical decisions and trade-offs

- **One read loop for the whole app (`engine.js`).** Screens declare what they need with `need(name, keys, fastKeys)` and drop it with `release(name)`; the loop reads the union. This keeps the half-duplex ELM327 from receiving interleaved commands and lets lambda sensors get priority. Trade-off: every new feature has to go through the scheduler instead of calling the adapter directly (documented as a rule in `CONTRIBUTING.md`).
- **Promise queue + prompt framing + `settle()` (`core.js`).** `cmd()` chains each command onto `queue`; `onData()` only resolves on `>`; after a timeout the next command waits for the late prompt. Trade-off: a slow adapter blocks everything behind it, but answers never get shifted.
- **Multi-PID requests on CAN with automatic fallback.** Up to 6 PIDs per `01` request, parsed with the `LEN` byte-length table in `parseMulti()`. If the first attempt fails, `engine.multi = false` and the loop reads one PID at a time. A PID that fails 3 times is skipped (simple circuit breaker). The repo notes the simulator reaches about 50 reads/s this way; real BLE adapters are reported as slower.
- **Protocol auto-detect, then brute-force fallback.** `ATSP0` with a 15 s window, then `ATSP6, 5, 4, 3, 7, 8, 9` one by one, because many clones fail auto-detection. `NO DATA` means the protocol is right and the ECU is slow, so the app asks again on it before switching; on K-line it stays silent for 5.5 s before reopening (the ECU only ends the previous session after 5 s). A failure is never cached: `state.pids` stays `null` and the engine retries every 10 s, reading only the voltage meanwhile. `test/car.test.js` covers this with a fake car (`test/fake-car.js`). `loadPids()` allows only one detection job at a time, since two in parallel would mix `ATSP0` and `0100` in the queue.
- **BLE robustness for cheap clones.** Known service/characteristic pairs (`FFE0/FFE1`, `FFF0/FFF1+FFF2`, `18F0`, one vendor UUID), heuristic fallback for unknown ones, up to 3 GATT attempts (some Samsung devices fail the first), 20-byte write chunks and switching between write-with/without-response when a clone lies about its properties.
- **Simulator at the transport level (`demo.js`).** The fake ELM answers AT and OBD strings with CAN multi-frame formatting and realistic latency, so protocol parsing, the scheduler and every screen are exercised without a car. Trade-off: it only simulates CAN 11-bit, so K-line timing issues only appear on real cars.
- **No framework, no build, global scripts.** Fast to start and contribute to, deployable as static files. Trade-off acknowledged in `VISAO.md`: load order in `index.html` matters and everything shares global scope; migrating to ES modules is on the roadmap.
- **Local-first storage.** Config in `localStorage` (small, synchronous, validated on every load and import); trip recordings in IndexedDB in a long `[t, key, value]` format so cars with different PIDs share one schema. Recordings are excluded from backups because of size and because GPS tracks are personal data.
- **Replay through dependency injection.** The recording is exposed as a source with the same `get` / `since` interface as `store`, so `gaugeState()` and `renderGauge()` draw replays with no extra code.
- **Security for a static app.** CSP `script-src 'self'`, `esc()` before any `innerHTML`, and `sanitizeCfg()` rebuilding imported backups field by field with bounded numbers and known keys.
- **Testing without touching the app.** `test/decode.test.js` loads the browser scripts into `node:vm` with a Proxy-based DOM stub, so decoding is unit-tested with zero dependencies. Trade-off: UI, transport and scheduler are not covered by automated tests yet.

## 7. Live mode and read-only MCP

Design, contract, migration, free-plan math and phases: [ao-vivo-mcp.md](ao-vivo-mcp.md) (Portuguese). The code is in `js/live.js`, `js/agent.js`, `api/_lib/live.js`, `api/_lib/mcp.js`, `api/_lib/mcp-tools.js`, `api/_lib/tokens.js` and `db/002_live_mcp.sql`; [api.md](api.md) is the contract. It is off by default and fail-closed: the server needs `LIVE_ENABLED=1` and the account in `LIVE_ALLOWED_USERS`, after the migration is applied.

```mermaid
sequenceDiagram
  participant ENG as engine.js (phone)
  participant LIVE as live.js
  participant API as api/ on Vercel
  participant DB as Neon gru1
  participant AG as Agent (MCP client)
  ENG->>LIVE: value events (in memory, as they arrive)
  Note over LIVE: every 2 s: last value of each key that changed
  LIVE->>API: POST /api/live/sessions/:id/frames (JWT)
  API->>DB: one transaction: rate limit, frame, latest state
  ENG->>LIVE: drive / alert / new DTC / adapter lost
  LIVE->>API: urgent frame at once (300 ms grouping)
  AG->>API: POST /api/mcp tools/call get_live_status (personal token)
  API->>DB: read latest state and events under RLS
  API-->>AG: structured result, GPS only if consent and token allow
  Note over AG,API: no tool writes, and the server has no path to the adapter
```

- Two tracks on purpose: live mode is the "now" (best effort, frames kept 48 h after the session); the full-resolution trip still goes through the existing outbox when the trip ends.
- Live mode turns on only by the user (button "Ao vivo") and off by itself (trip end, adapter lost for 120 s, 4 h, daily quota of 240 min per user and 600 in total, repeated errors). One session per user; reopening the same trip continues from `lastSeq`.
- No WebSocket, SSE or Neon Realtime in v1: Vercel Hobby bills its fixed 2 GB of memory while a request is open and cuts at 300 s; Neon Realtime is not offered in gru1 and rejects RLS tables.
- New tables (`db/002_live_mcp.sql`): `live_session`, `live_frame`, `live_event`, `live_usage`, `agent_token`, all with forced RLS. The token is looked up through an `app.token_hash()` context, the same pattern as share links.

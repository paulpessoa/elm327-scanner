# System design: ELM327 Scanner

## Problem and user
A car owner, or someone checking a used car, has an inexpensive ELM327 adapter and a phone and wants to read what the engine control unit reports: sensors, trouble codes, oxygen sensors and fuel consumption. The app does this from a web page, with no installation and no account.

## End-to-end flow

```mermaid
flowchart LR
  U[User] --> UI[Screens: dashboard, trips, codes, tools]
  UI -->|need / release| ENG[Reading engine js/engine.js]
  ENG --> CMD[Command queue js/core.js]
  CMD --> T{Transport}
  T --> BLE[Web Bluetooth]
  T --> SER[Web Serial]
  T --> DEMO[Simulator js/demo.js]
  BLE --> ELM[ELM327 adapter] --> ECU[Engine ECU]
  SER --> ELM
  ENG --> STORE[In-memory series and pub/sub]
  STORE --> UI
  UI --> LS[(localStorage)]
  UI --> IDB[(IndexedDB: trips)]
  UI -. user action only .-> EXT[Export, share sheet, AI web apps]
  SW[Service worker] --- UI
```

One important action, connecting:

1. The user taps Connect and picks BLE, serial or demo (`js/nav.js`).
2. The transport returns an object with `send`, `onData` and `close` (`js/core.js`, `js/demo.js`).
3. `initELM` resets and configures the adapter (`ATZ`, `ATE0`, `ATL0`, `ATS0`, `ATH0`, `ATSP0`).
4. A `connected` event fires; screens react (fault check, trip start, dashboard).
5. Screens declare the sensors they need; one loop plans requests, batches up to 6 PIDs per request on CAN and publishes decoded values.

## Data

| Store | Content | Access |
|---|---|---|
| `localStorage` (`elm327.cfg.v1`) | Vehicles, dashboard pages, alerts, current trip and trip summaries, refuels, maintenance | This origin, this device |
| IndexedDB (`elm327-rec`) | Time series, GPS track and events of recent trips (30 kept) | This origin; not part of the backup |
| Memory | Live samples, communication log, vehicle sheet (including VIN) | Lost on reload |
| Cache Storage | App files for offline use | Service worker |

## Decisions

| Decision | Rejected alternative | Why | Accepted cost |
|---|---|---|---|
| Web app with Web Bluetooth and Web Serial | Native mobile app | Nothing to install; one code base | No iPhone Safari support; depends on Chromium APIs |
| No framework, no build | Bundled SPA | Files are served as written; easy to contribute | Global scope and script order in `index.html` matter |
| No backend | Accounts and cloud sync | Nothing to operate; data stays on the device | Moving between devices needs manual backup |
| One serialized command queue | Parallel requests per screen | The adapter handles one command at a time | Sample rate is shared by all screens |
| On demand polling with fast and slow sensors | Read every sensor continuously | Higher rate where it matters | Values not on screen have no history |
| Network first service worker | Cache first | Users get the current version | Slower on poor connections than serving from cache |

## Paradigms and patterns

- Adapter: BLE, serial and simulator expose the same link interface (`js/core.js`, `js/demo.js`).
- Event driven: `connected`, `disconnected`, `tab`, `runstart` and others via `CustomEvent` (`js/core.js`, `js/trips.js`, `js/rec.js`); value pub/sub in `js/engine.js`.
- Declarative tables: PID definitions and decoders (`js/core.js`), sensor metadata (`js/engine.js`), plain language code ranges (`js/health.js`).
- Functional helpers: byte decoding and `decodeDTC` (`js/core.js`), covered by `test/decode.test.js`.
- Imperative DOM and canvas rendering (`js/gauges.js`, `js/dash.js`, `js/lambda.js`).
- Protocol resynchronization after timeouts (`settle` in `js/core.js`).

## Security

- No authentication, no secrets, no server of its own.
- Content Security Policy in `index.html` allows scripts only from the same origin; styles and fonts also from Google Fonts; `form-action` and `object-src` are blocked.
- Stored and imported configuration is rebuilt field by field (`sanitizeCfg` in `js/config.js`); text is escaped before reaching the DOM.
- Personal data: GPS tracks and VIN stay on the device unless the user exports or shares them. "Ask an AI" copies the data or places it in the URL of a third-party assistant.
- Weak points: inline styles are allowed; local data is not encrypted; a manual command field in the log screen lets the user send arbitrary commands to the adapter.

## Operation and cost

Static files on GitHub Pages. Tests run on push to `main` and on pull requests (`.github/workflows/test.yml`). There is no monitoring or error reporting; problems arrive through issues, helped by the in-app communication log.

## Limits and scale

More users add no server load beyond static hosting. What breaks first is hardware variety: clone adapters with unusual GATT services or command support, and slow non-CAN protocols. On one device, `localStorage` quota and the growing global scope are the next limits.

## Next milestones

| Milestone | Value to the user | Done when |
|---|---|---|
| Validation on real cars | Trustworthy inspection and cornering thresholds | Results recorded for several vehicles |
| Simulator based tests | Fewer regressions | CI exercises connection, reading loop and trips |
| ES modules | Safer changes | `rec.js`, `motion.js`, `inspect.js` import explicitly |
| Map background on trips | Easier to understand a trip | Track drawn over a map, CSP updated |
| Layout fix on bar and graph gauges | Readable values | The value no longer sits under the info button |

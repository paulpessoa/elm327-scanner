# System design: ELM327 Scanner

## Problem and user
A car owner, or someone checking a used car, has an inexpensive ELM327 adapter and a phone and wants to read what the engine control unit reports: sensors, trouble codes, oxygen sensors and fuel consumption. The app does this from a web page, with no installation. An account is optional and only matters for sending logs, trips or reports to the cloud.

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
  UI -. optional account, user sends .-> API[Optional API: api/ on Vercel and Neon]
  UI -- opt-in live mode, 2 s batches --> API
  AGENT[Claude Code or other agent] -- read-only MCP, personal token --> API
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
| IndexedDB (`elm327-rec`) | Time series, GPS track and events of recent trips (30 kept); the upload queue (`outbox`) | This origin; not part of the backup |
| Memory | Live samples, communication log, vehicle sheet (including VIN) | Lost on reload |
| Cache Storage | App files for offline use | Service worker |
| Cloud, live mode (`db/002_live_mcp.sql`) | Live sessions: latest state, 2 s frames kept 48 h after the session ends, urgent events; personal MCP tokens (SHA-256 only) | Only while the user turns live mode on; same RLS model |
| Cloud (Neon Postgres, optional) | Logs, trips and reports the user chose to send, and share links (token stored as SHA-256) | Only after sign-in and an explicit send; enforced by row level security. Live in production (checked on 2026-12-20). |

## Decisions

| Decision | Rejected alternative | Why | Accepted cost |
|---|---|---|---|
| Web app with Web Bluetooth and Web Serial | Native mobile app | Nothing to install; one code base | No iPhone Safari support; depends on Chromium APIs |
| No framework, no build in the front end | Bundled SPA | Files are served as written; easy to contribute | Global scope and script order in `index.html` matter |
| Local first, cloud only as an opt-in account | Login required, or cloud sync for everything | The app works with no login and no server; the cloud gets only what the user sends | Moving between devices needs manual backup, or the optional account |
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
- Outbox: the cloud send queue is kept in IndexedDB and `js/cloud.js` uploads what is pending (`docs/api.md`).

## Security

- The front end has no authentication and no secrets.
- The optional API (`api/`) has its own controls: login by e-mail code (Neon Auth in production, a local stub in development), JWT checked against the Neon Auth JWKS in production, origin checks on writes, per-user and per-IP rate limits, and a cron secret for the purge job.
- Content Security Policy, as a meta tag in `index.html` and as a header in `vercel.json`, allows scripts only from the same origin; styles and fonts also from Google Fonts; `form-action` and `object-src` are blocked.
- Stored and imported configuration is rebuilt field by field (`sanitizeCfg` in `js/config.js`); text is escaped before reaching the DOM.
- Personal data: GPS tracks and VIN stay on the device unless the user exports, shares or sends them to the account. Before queuing, the app removes GPS and VIN the user did not allow; the server refuses them again as a second check, not as a guarantee. "Ask an AI" copies the data or places it in the URL of a third-party assistant.
- Weak points: inline styles are allowed; local data is not encrypted; a manual command field in the log screen lets the user send arbitrary commands to the adapter.

## Operation and cost

Static files on GitHub Pages (no cloud there) and on Vercel at https://elm327-pi.vercel.app, where the optional API runs with Neon Postgres in São Paulo (gru1). The functions still run in the default region (iad1, seen in `x-vercel-id: gru1::iad1`), so each database call crosses the continent; moving them to gru1 is an owner decision listed in `docs/ao-vivo-mcp.md`. Tests run on push to `main` and on pull requests (`.github/workflows/test.yml`). There is no monitoring or error reporting; problems arrive through issues, helped by the in-app communication log.

## Limits and scale

Without the API, more users add no server load beyond static hosting. With it, the limits are per account (200 items and 100 MB), 60 writes per minute per user, and 120 requests per minute per IP for share links (`docs/api.md`). What breaks first on the device is hardware variety: clone adapters with unusual GATT services or command support, and slow non-CAN protocols. On one device, `localStorage` quota and the growing global scope are the next limits.

## Live mode and MCP

Design, migration, math and phases: [ao-vivo-mcp.md](ao-vivo-mcp.md) (Portuguese). Contract: [api.md](api.md). Implemented, off by default and fail-closed: it works only when the server has `LIVE_ENABLED=1` and the account is in `LIVE_ALLOWED_USERS`, after `db/002_live_mcp.sql` is applied.

- On the device the app is real time: values are published in memory as they arrive and the trip is written to IndexedDB every 5 s. Without live mode, the cloud receives a trip only after it ends.
- Live mode: the user turns it on with the "Ao vivo" button and it turns itself off (trip end, adapter lost for 120 s, 4 h, daily quota of 240 min per user and 600 in total). One session per user; reopening the same trip continues from `lastSeq`. The phone posts every 2 s only the keys that changed, with a pulse every 15 s; urgent events (alert, new trouble code, adapter lost, trip start or end, hard braking) go within about 300 ms. Offline there is no growing queue: it keeps the frame that failed, the current state and the pending events (up to 1 h in `localStorage`); the full trip still goes through the existing outbox.
- MCP: stateless Streamable HTTP endpoint at `POST /api/mcp` with JSON responses, read-only tools (`get_live_status`, `get_live_series`, `wait_for_update`, `list_live_sessions`, `list_items`, `get_trip_summary`). `wait_for_update` is a long poll of up to 20 s that checks the database every 2 s. The personal token (`elm_pat_`, 7, 30 or 90 days, at most 5 active) is created and revoked in the account screen, stored only as SHA-256 and valid only on this endpoint; reads run under RLS. GPS is returned only if the token, the current consent and the session all allow it; the VIN never. No tool can send a command to the car: the server has no path to the adapter.
- Server load: only changed values, a bucket of 40 batches per minute, 16 KB per batch, state capped at 200 keys, frames kept 48 h after the session ends (daily cron purge), 30 tool calls per minute per token (in memory), 10 refused tokens per minute per IP. With no live session the answer is cached for 60 s per token and carries `retryAfterS: 1800`, so an agent that asked just before the trip started may take up to 1 min to see it.
- Latency measured locally (stub server, demo mode, 15 samples, 2026-12-20), from the phone sending a frame to the agent receiving it through `wait_for_update`: p50 1.8 s, p90 2.0 s, max 2.0 s. The 2 s batch adds up to 2 s before that, so end to end is about 2 to 4 s; urgent events skip the batch wait.
- No WebSocket, SSE or Neon Realtime. Vercel Hobby bills the fixed 2 GB of memory while any request is open and cuts functions at 300 s; Neon Realtime is not offered in gru1 and rejects tables with RLS. Plain short HTTPS requests with a cursor are the default; the wait of at most 20 s exists only during a live session.
- Budget on the free plans, per live hour with one agent (2 s batches, agent every 10 s): about 2,190 invocations, 26 s of CPU, 0.27 Neon CU-hours. Neon compute (about 370 h/month) and invocations (about 456 h/month) run out first; a permanent long-poll would make Vercel memory run out at about 160 h/month. Going over pauses the whole deployment, so the server enforces a kill switch, an allowlist, daily minutes and a session cap.

## Next milestones

| Milestone | Value to the user | Done when |
|---|---|---|
| Validation on real cars | Trustworthy inspection and cornering thresholds | Results recorded for several vehicles |
| Simulator based tests | Fewer regressions | CI exercises connection, reading loop and trips |
| ES modules | Safer changes | `rec.js`, `motion.js`, `inspect.js` import explicitly |
| Live mode and read-only MCP in production | Follow a trip from Claude Code or another agent | `db/002_live_mcp.sql` applied, variables set, free plan usage measured (`docs/ao-vivo-mcp.md`) |
| Map background on trips | Easier to understand a trip | Track drawn over a map, CSP updated |
| Layout fix on bar and graph gauges | Readable values | The value no longer sits under the info button |

**English** | [Português](README.pt-BR.md)

# ELM327 Scanner

An OBD-II scanner that runs in the browser and talks to ELM327 adapters over **Web Bluetooth** (BLE) or **Web Serial** (classic Bluetooth / USB). No build step and no account needed: everything stays on the device. An optional account can send logs, trips and reports to a cloud store; it runs at https://elm327-pi.vercel.app. It also has an opt-in live mode and a read-only MCP server for AI agents, both off by default on the server.

[![Open the app](https://img.shields.io/badge/Open%20the%20app-live-2ea44f?style=for-the-badge)](https://paulpessoa.github.io/elm327-scanner/) [![tests](https://github.com/paulpessoa/elm327-scanner/actions/workflows/test.yml/badge.svg)](https://github.com/paulpessoa/elm327-scanner/actions/workflows/test.yml)
![Vanilla JS](https://img.shields.io/badge/JavaScript-vanilla-f7df1e?logo=javascript&logoColor=000) ![PWA](https://img.shields.io/badge/PWA-offline-5a0fc8?logo=pwa&logoColor=fff) ![Web Bluetooth](https://img.shields.io/badge/Web%20Bluetooth-BLE-0082fc?logo=bluetooth&logoColor=fff) ![Web Serial](https://img.shields.io/badge/Web%20Serial-SPP%20%2F%20USB-555) ![No build step](https://img.shields.io/badge/build-none-brightgreen) ![MIT license](https://img.shields.io/badge/license-MIT-blue)

No adapter? Use **Demo mode** (**Modo demonstração**): a simulated ELM327 wired to a virtual engine.

![Full dashboard on desktop with RPM dial, speed, coolant temperature, fuel economy and oxygen sensor trace](docs/screenshots/desktop-dashboard.png)

| Simple mode | Dashboard on a phone | Oxygen sensors | Used-car inspection |
|---|---|---|---|
| ![Simple mode on a phone](docs/screenshots/mobile-simple.png) | ![Full dashboard on a phone](docs/screenshots/mobile-dashboard.png) | ![Pre and post catalyst oxygen sensor scope](docs/screenshots/lambda.png) | ![Used-car inspection report](docs/screenshots/inspection.png) |

<sub>Screenshots taken in demo mode (simulated engine). The app UI is in Brazilian Portuguese.</sub>

**Live app:** https://paulpessoa.github.io/elm327-scanner/

## About / Problem

Cheap ELM327 dongles are everywhere, but most apps that use them are closed, ad-supported, or ask for an account. This project answers a simple need: **arrive at the mechanic knowing what the car is saying**. It reads what the engine ECU already reports through the OBD-II port (sensors, trouble codes, lambda sensors, fuel consumption), so the driver can follow the car's health, talk to the mechanic with data in hand and avoid replacing parts by guesswork.

It is read-only by design. Generic OBD-II is for **reading**; the only write the app performs is clearing trouble codes (mode `04`), and only after the user confirms. Reprogramming modules, coding parts or touching the immobilizer needs manufacturer tools and access codes, which this app does not have and does not attempt. It does not replace a mechanic: it is the "lab exam" you bring to the appointment.

## Features

- **Car-mount friendly UI**: fixed bottom bar (Dashboard, Trips, Faults, Tools, Settings), portrait or landscape, single Connect button. The phone's Back button navigates between screens (hash routing).
- **Multiple vehicles**: each car keeps its own consumption settings, fuel price, calibration, alerts, trip, baseline, maintenance and fill-ups.
- **Customizable dashboard**: several pages of **needle, arc, digital, bar, vertical bar and chart** widgets, each with scale, color, size, peak marker, min/avg/max and **built-in history** (10 s to 15 min). Long-press to configure; landscape full screen for the car mount.
- **Simple mode** (default on a fresh install): one "All good / Attention / See a mechanic" verdict and four large cards (coolant, battery, current and average fuel economy).
- **Fault check on connect**: reads stored and pending codes, flags new ones and explains the most common codes in plain Portuguese.
- **"i" button on every sensor**: what the value means, whether it is normal right now (cold/warm engine, idle/driving), common causes and comparison with the car's own baseline.
- **Used-car inspection**: a ~40 s report combining stored, pending and **permanent** codes, signs of **recently cleared codes** (distance and warm-ups since clear, incomplete monitors), battery, temperature, fuel trims, idle, VIN and ECU odometer when available. Prints to PDF.
- **Trips**: one per connection, with km, km/L, cost, idle time, high RPM, hard accelerations, braking and **cornering** (from the phone's motion sensor), driving-style rating and tips.
- **Trip replay**: each trip records readings, GPS track and events to IndexedDB; play back at 1x to 60x using your own dashboard widgets, a timeline and a speed-colored track. CSV export. Keeps the 30 most recent trips.
- **Mileage and maintenance**, **fill-ups** (real km/L between full tanks and the ethanol vs. gasoline break-even for your car).
- **Per-sensor alerts** (min/max) with delay and hysteresis: widget turns red, beeps, vibrates and sends a system notification.
- **Lambda sensors**: oscilloscope of pre/post-catalyst sensors with priority polling, switch rate, frequency, amplitude, rich time, response time, **catalyst index**, automatic diagnosis (closed loop only) and a throttle **response test**. Wideband sensors supported.
- **Fuel consumption**: L/h, instant and trip km/L, **km/L for each km driven**, L/100 km, cost. Litres come from the ECU (PID `5E`), the MAF or speed-density (MAP + RPM + IAT), and the app shows which. Optional **phone GPS** as distance source.
- **Outside the app**: keep screen on (Wake Lock), **picture-in-picture** floating gauges, values in the Android **lock-screen media player** and a persistent notification.
- **Adapter info sheet**: version, clone test, protocol, supported PIDs, OBD standard, fuel type, VIN and GATT services. Battery voltage (`ATRV`) with calibration (`ATCV`).
- **Faults**: read (`03`), pending (`07`), permanent (`0A`), clear (`04`), readiness monitors and freeze frame (`02`).
- **Share / ask an AI**: export the current screen or a full report as JSON, or open ChatGPT, Claude or Gemini with a prepared mechanic prompt.
- **Backup** (export/import of dashboards, alerts, trip and settings), **offline** and installable as a **PWA**.
- **Optional account**: sign in with a code sent by e-mail to send logs, trips and reports to a cloud store, and to share a link that expires. Without an account the app works as described above. The API runs on Vercel with Neon Postgres (https://elm327-pi.vercel.app); on GitHub Pages the account does not appear.
- **Live mode and MCP for agents** (opt-in): the "Ao vivo" button sends what changes while you drive, and Claude Code or another agent follows the trip through a read-only MCP server with a personal token. The server keeps it off unless `LIVE_ENABLED=1` and the account is in `LIVE_ALLOWED_USERS`. See [docs/mcp.md](docs/mcp.md) and [docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md).
- **Demo mode**: a fake ELM327 (CAN 11-bit 500k) that answers the same AT and OBD commands, so the whole app runs without a car.

### Browser support

| | Web Bluetooth (BLE) | Web Serial (classic BT / USB) | Floating window | Lock screen |
|---|---|---|---|---|
| Chrome Android (Samsung: use Chrome, not Samsung Internet) | yes | depends on version | yes | yes (media player) |
| Chrome/Edge on Windows, macOS, Linux | yes | yes (117+) | yes | media controls |
| iPhone | only via the Bluefy app | no | no | no |

Bluetooth requires HTTPS or `localhost` and does not work inside an iframe.

## Tech stack

| Layer | Tech | Why |
|---|---|---|
| UI | Plain HTML + CSS (`index.html`, `app.css`), Canvas 2D for gauges and charts | No framework or build in the front end: clone, serve, done. Canvas keeps 6 widget types fast at dozens of updates per second. |
| Logic | Vanilla JavaScript, classic `<script>` files sharing global scope | One vendored library (driver.js); script order in `index.html` defines load order. |
| Hardware link | Web Bluetooth (GATT notify/write), Web Serial (SPP / USB, 38400 baud) | Talk to cheap ELM327 clones straight from the browser, no native app. |
| Protocol | ELM327 AT commands + SAE J1979 OBD-II modes `01 02 03 04 07 09 0A` | Generic diagnostics (OBD-II, EOBD, OBDBr), read-only except clearing codes, with protocol auto-detection and per-protocol fallback. |
| Storage | `localStorage` (config, validated on load), IndexedDB (trip recordings) | Local-first: data stays on the device unless the user exports it, or signs in and sends it to the optional account. |
| Offline / install | Service worker (network-first), Web App Manifest | Opens in a garage with no signal; installable on Android. |
| Device APIs | Geolocation, DeviceMotion, Wake Lock, Picture-in-Picture, Media Session, Notifications | Distance by GPS, cornering g-force, dashboard use in a car mount. |
| Security | CSP `script-src 'self'`, `esc()` on every `innerHTML`, `sanitizeCfg()` on imports | Backups are untrusted input; no inline or third-party scripts. |
| Tests / CI | `node:test` + `node:vm` (no dependencies), GitHub Actions on Node 22 | Unit tests for PID and DTC decoding without changing the browser code. |
| Optional cloud | Vercel Functions in `api/`, Neon Postgres, Neon Auth (e-mail code) | Only for the optional account. `api/` is the only folder with a `package.json`. |

## Architecture

The app is a local-first telemetry pipeline: transport, ELM327 protocol queue, demand-driven scheduler, in-memory time series and screens that subscribe to values.

```mermaid
flowchart LR
  ADP["ELM327 adapter"] -->|"BLE / Serial bytes"| T["Transport (core.js: connectBLE, connectSerial, demo.js)"]
  T --> P["Protocol queue (cmd, rawCmd, settle)"]
  P --> E["Read loop (engine.js: need, plan, readGroup)"]
  E --> S["Store + pub/sub (store.set, engineOn)"]
  S --> UI["Screens (dash, alerts, lambda, trips, health, inspect)"]
  S --> REC["Trip recorder (rec.js to IndexedDB)"]
  UI -->|"need / release"| E
```

The optional cloud sits beside this pipeline: `cloud.js` keeps an upload queue in IndexedDB and sends finished trips, logs and reports to `api/` (Vercel Functions, Neon Postgres in gru1, row level security on every table).

**Live mode and read-only MCP.** On the device the app is real time (values in memory as they arrive, trip written to IndexedDB every 5 s). The opt-in "Ao vivo" button also sends it to the cloud: every 2 s only the values that changed, a pulse every 15 s, and urgent events (alert, new trouble code, adapter lost, trip start or end, hard braking) within about 300 ms. It turns itself off (trip end, adapter lost for 120 s, 4 h, daily quota). Agents read it through a stateless Streamable HTTP MCP endpoint (`POST /api/mcp`) with read-only tools and a personal token. No WebSocket or SSE: on the free Vercel and Neon plans, short requests cost less than open connections. No tool can send a command to the car because the server has no path to the adapter. It is off by default and fail-closed: it needs `db/002_live_mcp.sql`, `LIVE_ENABLED=1` and the account in `LIVE_ALLOWED_USERS`.

```mermaid
flowchart LR
  E["engine.js values"] --> L["live.js: 2 s batches, urgent at once"]
  L -->|"POST frames (JWT)"| A["api/ on Vercel"]
  R["rec.js + cloud.js outbox (exists)"] -->|"full trip at the end"| A
  A --> D[("Neon gru1, RLS")]
  G["Claude Code or other agent"] -->|"POST /api/mcp, read-only"| A
```

Design, contract, migration, free-plan math and phases: [docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md) (Portuguese).

Full diagrams (components, user flows, connect + PID request sequence, data model, state machine, live mode): [docs/architecture.md](docs/architecture.md).

## Getting started

### Prerequisites

- Any static file server (`python3` or `npx serve`).
- Chrome or Edge (desktop or Android) for Bluetooth / Serial. Demo mode works without hardware.
- Node.js 22 only to run the tests (same version as CI).

### Install and run

```bash
git clone https://github.com/paulpessoa/elm327-scanner.git
cd elm327-scanner
python3 -m http.server 8000      # or: npx serve .
# open http://localhost:8000 in Chrome and tap "Modo demonstração"
```

### Environment variables

The app needs none. The optional API in `api/` reads its own variables, listed in `.env.example`. Without them the API stays off and the app behaves as before.

### Build

The front end has no build step and nothing to install (its only library, driver.js, is copied into `vendor/`). The repository root is deployed as-is to GitHub Pages (`.nojekyll` is present). Only `api/` has a `package.json` (the Neon driver and `jose`), used by the optional API on Vercel. When adding a JS file, also add it to `FILES` in `sw.js` (without `?v`). Every published change to an app file (HTML, CSS or JS) bumps `CACHE` in `sw.js` and the `?v=` on the CSS and scripts of `index.html`, `share.html` and `privacidade.html` together: they always carry the same number, and `test/pages.test.js` checks it. Without `?v`, returning users can get the new HTML with old CSS and JS from the browser cache.

### Test

```bash
node --test    # PID and trouble code decoding
```

`test/decode.test.js` loads `js/config.js`, `js/engine.js` and `js/core.js` into a `vm` context with a DOM stub and checks mode 01 PID decoding, DTC decoding and response-line parsing. CI runs it on every push to `main` and on pull requests. `node --test` also runs the API tests in `test/api/` and `test/cloud.test.js`, without `npm install`.

## Project structure

<a id="arquivos"></a>

```
.
├── index.html, app.css          # single page, all screens, styles and CSP
├── manifest.webmanifest, sw.js  # PWA install and offline cache
├── js/
│   ├── core.js                  # BLE/Serial transport, ELM327 protocol, PID table, info sheet, DTCs, export
│   ├── engine.js                # single read loop, multi-PID batching, history store, calculated sensors
│   ├── config.js                # local config and validation of everything imported
│   ├── gauges.js, dash.js       # widgets and dashboard pages
│   ├── alerts.js, lambda.js     # alerts with hysteresis, lambda oscilloscope
│   ├── outside.js               # wake lock, picture-in-picture, lock-screen player, notification
│   ├── trips.js, rec.js         # trips and driving style, IndexedDB recording and replay
│   ├── health.js, explain.js    # simple mode, fault check, plain-language explanations
│   ├── inspect.js               # used-car inspection report
│   ├── gps.js, motion.js        # GPS distance, lateral g from the phone
│   ├── cars.js, maint.js        # vehicles, model catalog and baseline, maintenance
│   ├── settings.js, demo.js     # consumption settings and backup, ELM327 simulator
│   ├── nav.js, main.js          # bottom bar, connect and share, startup
│   ├── cloud.js, account.js     # optional account: sign-in, send queue, account screens
│   └── guide.js                 # first-run guide (driver.js, in vendor/driver)
├── api/                         # optional account API (Vercel Functions, Neon), see docs/api.md
├── test/decode.test.js          # node:test unit tests
└── docs/                        # screenshots, VISAO.md, architecture, system design and design system
```

## Documentation

- [docs/architecture.md](docs/architecture.md) - components, user flows, sequence diagram of connect + AT/OBD loop, data model, trade-offs ([PT-BR](docs/architecture.pt-BR.md))
- [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) - system design, decisions and known limits
- [docs/api.md](docs/api.md) - HTTP contract of the optional account API (Portuguese)
- [docs/fase0.md](docs/fase0.md) - steps used to provision Neon and Vercel (Portuguese)
- [docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md) - live mode and read-only MCP server: design, contract, limits, phases (Portuguese)
- [docs/mcp.md](docs/mcp.md) - how to connect an agent (Portuguese)
- [docs/design-system.md](docs/design-system.md) - color tokens, typography, components, accessibility ([PT-BR](docs/design-system.pt-BR.md))
- [docs/VISAO.md](docs/VISAO.md) - vision document (Portuguese): the patterns the app uses, current limits, product ideas and what was built
- [CONTRIBUTING.md](CONTRIBUTING.md) - how to run, where to start and code rules (Portuguese, English issues/PRs welcome)
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

### Security and privacy

- No data leaves the device unless the user exports it, asks an AI, or signs in and sends it to the optional account. Reports may contain the vehicle VIN.
- Trip recordings (including the GPS track) live in the browser's IndexedDB, outside the backup, and are erased with "Apagar dados deste aparelho".
- `Content-Security-Policy` with `script-src 'self'`: no inline or third-party script runs.
- Before the optional account sends anything, GPS and VIN are unchecked by default. The app removes GPS and VIN the user did not allow before queuing them, and the server refuses them as a second check, not as a guarantee.
- Imported backups are rebuilt field by field (known keys, bounded numbers, short strings); text is always escaped before rendering.

## Roadmap

From the "next steps" in [docs/VISAO.md](docs/VISAO.md):

- [ ] Real-car testing of the inspection (cold and warm engine) and calibration of the 0.35 g cornering threshold
- [ ] Map background (MapLibre or Leaflet) under the recorded GPS track (first external service dependency, needs a CSP change)
- [ ] Migrate to ES modules, starting with `rec.js`, `motion.js` and `inspect.js`
- [ ] Automated end-to-end tests against the simulator (headless Chrome in demo mode)
- [x] Live mode and read-only MCP for agents ([docs/ao-vivo-mcp.md](docs/ao-vivo-mcp.md))
- [ ] Later: the camera-based driver-attention module

## Contributing

Contributions are welcome, including during **Hacktoberfest**: code, car profiles, explanatory texts and tests on your own car. There is no build, so clone, run the server above and use **Demo mode**. To try the optional account without the cloud, run `node scripts/dev.mjs --stub` (any e-mail, code `000000`). Start with the [`good first issue`](https://github.com/paulpessoa/elm327-scanner/labels/good%20first%20issue) and [`hacktoberfest`](https://github.com/paulpessoa/elm327-scanner/labels/hacktoberfest) labels, or report how it went on your car with the [My car](https://github.com/paulpessoa/elm327-scanner/issues/new?template=carro.yml) issue template.

## License

[MIT](LICENSE) © 2026 Paul Pessoa

## Author

**Paul Pessoa** - Frontend Engineer, Brazil

- GitHub: [paulpessoa](https://github.com/paulpessoa)
- LinkedIn: [linkedin.com/in/paulmspessoa](https://linkedin.com/in/paulmspessoa)

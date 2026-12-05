# ELM327 Scanner

[Leia em português](README.pt-BR.md)

An OBD-II scanner that runs in the browser and talks to ELM327 adapters through **Web Bluetooth** (BLE) or **Web Serial** (classic Bluetooth or USB). No build step, no account and no server of its own.

It is for car owners who want to know what the engine control unit is reporting before going to a workshop, and for people checking a used car. The app interface is in Brazilian Portuguese.

[Open the live app](https://paulpessoa.github.io/elm327-scanner/) · [![tests](https://github.com/paulpessoa/elm327-scanner/actions/workflows/test.yml/badge.svg)](https://github.com/paulpessoa/elm327-scanner/actions/workflows/test.yml) · [MIT license](LICENSE)

No adapter? Choose **Modo demonstração** (demo mode) on the connect sheet: a simulated ELM327 with a virtual engine.

![Full dashboard on desktop with RPM dial, speed, coolant temperature, fuel economy and oxygen sensor trace](docs/screenshots/desktop-dashboard.png)

| Simple mode | Dashboard on a phone | Oxygen sensors | Used car inspection |
|---|---|---|---|
| ![Simple mode on a phone](docs/screenshots/mobile-simple.png) | ![Full dashboard on a phone](docs/screenshots/mobile-dashboard.png) | ![Pre and post catalyst oxygen sensor scope](docs/screenshots/lambda.png) | ![Used car inspection report](docs/screenshots/inspection.png) |

<sub>All images come from demo mode (simulated engine).</sub>

## Features

- Customizable dashboard (dial, arc, digital, bars, graph) and a simple "all good / attention / see a mechanic" mode.
- Trouble codes: stored, pending and permanent, with plain language explanations; clearing codes only after confirmation.
- Used car inspection that looks for signs of recently cleared codes, printable or saved as PDF.
- Oxygen sensor scope with metrics, catalyst index and a response test.
- Fuel economy, trips with replay and CSV export, optional phone GPS and motion sensor, refuelling and maintenance log.
- Per sensor alerts, several vehicle profiles, backup export and import.
- Picture-in-picture window, lock screen media controls, screen wake lock; works offline as a PWA.

The full list is in the [Portuguese README](README.pt-BR.md#o-que-faz).

## Compatibility

| Browser | Web Bluetooth (BLE) | Web Serial (classic Bluetooth or USB) | Floating window | Locked screen |
|---|---|---|---|---|
| Chrome on Android (not Samsung Internet) | yes | depends on version | yes | yes (media player) |
| Chrome or Edge on Windows, macOS, Linux | yes | yes (117+) | yes | media controls |
| iPhone | only through the Bluefy app | no | no | no |

Bluetooth requires HTTPS or `localhost` and does not work inside an iframe.

## Stack

HTML, CSS and plain JavaScript with no dependencies and no build. Web Bluetooth, Web Serial, Canvas, IndexedDB, localStorage, Service Worker. Tests use `node:test`; CI runs on GitHub Actions; hosting is GitHub Pages.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000 in Chrome or Edge
```

```bash
node --test    # PID and trouble code decoding
```

## Privacy and safety

- There is no backend. Settings stay in `localStorage` and trip recordings (including GPS track) in IndexedDB.
- Data leaves the device only when you export it, share it or open it in an AI assistant. Reports may contain the vehicle VIN.
- The page loads its font from Google Fonts.
- Generic OBD-II is used for reading. The only write is clearing trouble codes, after confirmation. The app does not reprogram modules and does not replace a mechanic.

## Status and next steps

Live on GitHub Pages. Automated tests cover only the decoding helpers, and real use needs an ELM327 adapter. Next: validate the inspection and cornering detection on real cars, extend tests using the simulator, move to ES modules, and add a map background to recorded trips. See [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md).

## Contributing

See the [contributing guide](CONTRIBUTING.md) (Portuguese; issues and pull requests in English are welcome).

## License

[MIT](LICENSE)

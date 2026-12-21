# Edge Studio desktop (in development)

The Windows and macOS app described in [ADR 0050](../docs/adr/0050-desktop-edge-studio-as-an-electron-app.md). It runs
the shared backend and frontend in Electron, with a bundled Java runtime and the same Minima Core version as the Pi.
Java runtimes are pinned in `runtime.lock.json` for Windows (x64) and macOS (x64 and arm64). The Windows build is
signed with Azure Artifact Signing in the release workflow; the macOS build is not signed yet. Auto-update
(`src/autoUpdate.ts`, electron-updater with GitHub Releases) installs only updates signed by the same publisher
(ADR 0050).

## Run it on Windows

Run these from a Windows terminal (not WSL) in the repository root:

```bat
npm --prefix backend ci && npm --prefix backend run build
npm --prefix frontend ci && npm --prefix frontend run build
cd desktop
npm install
npm run fetch-runtime
npm run stage
npm start
```

- If `node_modules\electron\dist` is missing after `npm install` (npm can skip dependency install scripts), run
  `node node_modules\electron\install.js`.
- `fetch-runtime` downloads the Temurin Java runtime and the Minima Core jar into `runtime/` and checks each against
  `runtime.lock.json`. The jar comes from a pinned commit of
  [spartacusrex-minima/minima-core](https://github.com/spartacusrex-minima/minima-core) and is the same file as in the
  `minimaglobal/minimacore` image the Pi runs. It also extracts the marketplace publisher from the image that
  `docker-compose.yml` pins, verifying every digest.
- `stage` copies the built backend and frontend into `staged/` and installs the backend's production dependencies.
  Run it again after rebuilding either.

## Build the Windows installer

After `fetch-runtime` and `stage` (above), from `desktop`:

```bat
npm run dist
```

This writes `release\Edge-Studio-Setup-<version>.exe`, using the root `package.json` version. The installer:

- installs for the current Windows user only, into `%LOCALAPPDATA%\Programs\edge-studio-desktop`, without admin
  rights, and adds a Start-menu shortcut and an uninstaller;
- asks a running Edge Studio to quit (`--quit`) and waits for Minima to shut down before replacing files;
- carries Minima Core's licence in `resources\runtime\minima\LICENSE`;
- leaves `%APPDATA%\Edge Studio` (wallet and data) in place when uninstalled.

The [Desktop installer workflow](../.github/workflows/desktop-windows.yml) builds the same installer on a GitHub-hosted
Windows runner for each release tag, or when started by hand, and uploads it as a workflow artifact.

A local build, or a run without the `release-signing` environment's variables, is not code-signed, so Windows
SmartScreen shows "Windows protected your PC". Choose **More info → Run anyway**.

## Build the macOS app

The [macOS workflow](../.github/workflows/desktop-mac.yml) builds `release/Edge-Studio-<version>-x64.dmg` and
`release/Edge-Studio-<version>-arm64.dmg` on a GitHub-hosted Mac for each release tag, or when started by hand, and
attaches them to the release. On a Mac the same build is:

```sh
npm install                                  # repository root
npm --prefix backend run build
npm --prefix frontend run build
cd desktop
npm ci
node scripts/fetch-runtime.mjs darwin-x64
node scripts/fetch-runtime.mjs darwin-arm64
NPM_CONFIG_IGNORE_SCRIPTS=true npm run stage
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac
```

The app is signed ad-hoc only, since Apple Silicon runs no unsigned code. Without an Apple Developer ID it is not
notarized, so macOS asks the user to allow it under **System Settings → Privacy & Security → Open Anyway** the first
time. macOS builds can only be made on macOS.

## Where things live

Everything the app writes is in `%APPDATA%\Edge Studio`:

| Path | Contents |
| --- | --- |
| `data\` | Edge Studio database and files |
| `minima\` | Minima node data, including the wallet keys |
| `minima\backups\` | Minima backups made from Edge Studio |
| `logs\backend.log`, `logs\minima.log`, `logs\publisher.log` | Process output |
| `app-secret.bin`, `minima-rpc-password.bin`, `marketplace-delivery-secret.bin` | Generated secrets, encrypted with the OS credential store |

Deleting `minima\` deletes the node's wallet. Back it up first.

## How it runs

- The backend listens on `127.0.0.1` and also serves the frontend (`FRONTEND_DIST_DIR`). It keeps the port of its
  first launch (`data\backend-port`), so UI preferences in browser storage survive restarts; it picks a new one only if
  that port is taken.
- Minima Core uses its default ports: P2P `9001` and RPC `9005`. RPC requires a generated password
  (`MINIMA_RPC_PASSWORD`), because the node listens on every interface.
- The backend runs with `EDGE_STUDIO_PLATFORM=desktop`, so Devices offers only HTTP, webhook, MQTT and "This PC system
  data" devices; Raspberry Pi hardware (GPIO, camera, I2C sensors, SPI display) and Hardware support are not shown.
- The marketplace publisher runs in managed mode on `127.0.0.1` and reads its configuration from the backend with the
  delivery secret. As on the Pi, it is idle until Edge Studio is connected to the marketplace; buyers reach it through
  the marketplace relay.
- Closing the window hides it; Edge Studio keeps running in the tray (notification area) so automations and
  marketplace deliveries continue. Open or quit it from the tray icon. Starting it again opens the window;
  starting it with `--quit` stops the running app.
- While it runs, it keeps the system from sleeping (the screen can still turn off).
- When Minima exits on its own (after a resync, `quit`, or a crash), the app starts it again, like Docker's
  `unless-stopped` policy on the Pi, waiting longer each time if it keeps exiting soon after starting. The backend's
  Restart, Resync and node state use the app's reports on the node process in place of Docker; the Minima page shows
  them as **Node process**.
- Settings explains updating (run a newer installer) and uninstalling (Windows Settings → Apps) in place of the Pi's
  update page and uninstall command, and the sidebar shows no update notice.
- Quitting stops the publisher, asks the backend to stop, then sends Minima `quit` and waits up to 60 seconds before
  killing it.

# Edge Studio desktop (in development)

The Windows and macOS app described in [ADR 0050](../docs/adr/0050-desktop-edge-studio-as-an-electron-app.md). It runs
the shared backend and frontend in Electron, with a bundled Java runtime and the same Minima Core version as the Pi.
Only Windows (x64) is pinned in `runtime.lock.json` so far; there is no installer, tray, or auto-update yet.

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
  `minimaglobal/minimacore` image the Pi runs.
- `stage` copies the built backend and frontend into `staged/` and installs the backend's production dependencies.
  Run it again after rebuilding either.

## Where things live

Everything the app writes is in `%APPDATA%\Edge Studio`:

| Path | Contents |
| --- | --- |
| `data\` | Edge Studio database and files |
| `minima\` | Minima node data, including the wallet keys |
| `logs\backend.log`, `logs\minima.log` | Process output |
| `app-secret.bin`, `minima-rpc-password.bin` | Generated secrets, encrypted with the OS credential store |

Deleting `minima\` deletes the node's wallet. Back it up first.

## How it runs

- The backend listens on `127.0.0.1` and also serves the frontend (`FRONTEND_DIST_DIR`). It keeps the port of its
  first launch (`data\backend-port`), so UI preferences in browser storage survive restarts; it picks a new one only if
  that port is taken.
- Minima Core uses its default ports: P2P `9001` and RPC `9005`. RPC requires a generated password
  (`MINIMA_RPC_PASSWORD`), because the node listens on every interface.
- Quitting asks the backend to stop, then sends Minima `quit` and waits up to 60 seconds before killing it.

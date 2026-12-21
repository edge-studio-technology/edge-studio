# 0050: Desktop Edge Studio as an Electron App in This Repository

**Status:** Accepted
**Date:** 2026-12-11

## Context

Edge Studio is to ship as native Windows and macOS apps alongside the Raspberry Pi version. The desktop apps need
Integritas Connect, OS device data (network, battery, CPU, RAM, disk, GPU, temperature), Integritas stamping,
marketplace publishing, the Minima node and wallet, and automation. Other features may be shown as "Coming soon".

On the Pi, the backend, frontend, Minima Core and the marketplace publisher run as Docker Compose services. The
backend reaches Minima at `minima:9005`, uses container paths (`/data`, `/minima-backups`), reads the Docker socket for
status and node restarts, is updated by the update agent, and reaches hardware through the host agent and helpers.
Marketplace publishing depends on the publisher, a Node.js service from `edgeMarketPlaceDelivery` shipped only as an
image (ADR 0046), and on the node's `keys`, `sign`, `verify` and `getaddress` RPCs (ADRs 0045, 0047).

## Decision

- **One repository.** Desktop is a new `desktop/` part (the Electron shell) beside `backend/` and `frontend/`. The Pi
  and desktop products share the backend and frontend code and one release-please version; desktop installers are
  attached to the same release.
- **One app for Windows and macOS.** Platform differences are limited to packaging, code signing, the bundled Java
  runtime and OS data probes.
- **The platform is chosen once, at start-up.** The backend reads `EDGE_STUDIO_PLATFORM` (`pi` or `desktop`) and
  selects adapters for the Minima node lifecycle and restart, updates, and the device and block catalogue. It reports
  what is available through the host-capabilities API, and the frontend shows unavailable features as "Coming soon"
  or hides them. Feature code does not branch on the platform.
- **Desktop processes.** The Electron main process starts:
  - the backend as a Node child process, listening only on `127.0.0.1` on a port Electron picks;
  - the Java Minima Core node, the same version the Pi pins, downloaded from the `spartacusrex-minima/minima-core`
    repository at a pinned commit and checked by sha256 (the same file as in the Pi's image), with a Temurin Java
    runtime per platform pinned by checksum. The node has no setting to keep RPC on `127.0.0.1` and answers on every
    interface, so the app always sets a random RPC password (`MINIMA_RPC_PASSWORD`) that the backend sends as HTTP
    Basic auth;
  - the publisher in managed mode as a Node child process on `127.0.0.1`, with a generated delivery secret. Its
    code is the `/app` folder of the publisher image `docker-compose.yml` pins, checked against that digest, so the Pi
    and desktop share one pin. The backend tells it the listing-files folder (`PUBLISHER_LISTING_FILES_DIR`), which
    on desktop is the backend's own folder rather than the Pi's container mount;
  - a window that loads the frontend build.

  Runtime data lives in the OS application data folder.
- **Same sign-in.** The local admin PIN login and Integritas Connect work as on the Pi.
- **Automation runs on desktop.** Pi hardware sources and blocks (GPIO, Raspberry Pi Camera, BME280/BME680, BH1750,
  PIM576) are unavailable: the backend reports the device types its platform supports with its capabilities and
  refuses the others, and the Devices page offers only those types and hides Hardware support. The Webhook Receiver
  accepts calls only from the same machine.
- **Device System Data gains battery, GPU, temperature and network statistics** on both platforms. A field the OS
  does not provide is reported as unavailable. The data-source rule against stable identifiers (MAC addresses, Wi-Fi
  SSIDs, serial numbers) still applies.
- **The app stays online in the tray.** Closing the window keeps the backend, node and publisher running, and the
  app prevents system sleep while it runs, so buyers and automations keep working. Quitting from the tray stops
  everything.
- **Uninstall keeps the Minima data folder.** The node key is the seller's marketplace identity (ADR 0047).
- **Windows code signing.** Azure Artifact Signing signs `Edge Studio.exe`, its uninstaller, the installer and
  electron-builder's `elevate.exe` during the release build (`win.azureSignOptions`), so `latest.yml` carries the
  signed installer's checksum. GitHub signs in to Azure through OpenID Connect from the `release-signing` environment:
  no secret is stored, and the environment limits signing to release tags and `main` and can require a person to
  approve each run. The bundled Java runtime's executables keep the Eclipse Foundation's signature. Builds without the
  environment's variables stay unsigned.
- **Updates.** Desktop updates through electron-updater from this repository's GitHub Releases: the release workflow
  attaches `latest.yml` and the installer's blockmap after the installer. The app checks at start and every 6 hours,
  downloads in the background and installs only when the user picks **Restart now**; the installer then stops the app
  and the Minima node cleanly. The updater installs an update only when its installer is signed by the publisher in
  `app-update.yml`, so a GitHub account alone cannot push code to desktop installs; unsigned, it would check only a
  checksum in the same release. Updates are therefore on from the first release after signing was verified (0.50.0).
  The update agent and host agent remain Pi-only.

## Alternatives considered

- **A repository per platform (Pi, Windows, Mac).** Every shared fix would be ported up to three times, and the copies
  drift.
- **A long-lived branch per platform.** Every change on `dev` becomes a merge into the other branches, with
  conflicts in exactly the shared files.
- **Separate Windows and macOS apps.** The differences are packaging-level and handled by Electron's tooling.
- **Run the existing Compose stack under Docker Desktop.** Not a native app, a heavy prerequisite for users, and
  Docker Desktop's commercial licensing applies to company use.
- **Tauri.** Smaller binaries, but the backend is Node.js, so it would need a bundled Node sidecar anyway.
- **The C++ Minima node.** Not chosen: the Java node matches the Pi's Minima Core RPC surface, which publishing,
  backups and resync depend on.
- **A separate desktop publisher build from the delivery repository's CI.** Not chosen: the repository is private, so
  a public build of Edge Studio cannot fetch it anonymously, and a second artifact needs a second pin to keep in step
  with the Pi's image.
- **Platform checks throughout feature code.** Spreads the difference across the codebase instead of a few
  adapters.

## Consequences

- The desktop depends on the publisher image's layout: the publisher's code and production dependencies in `/app`,
  copied by `COPY ... /app/...` steps, and no native modules. The fetch script fails if that changes.
- The backend uses `better-sqlite3` 13 or later, whose bundled N-API binaries load in any Electron version without a
  rebuild.
- Electron's Node uses BoringSSL, which has no SHA3. The backend hashes with native SHA3-256 where the runtime has it
  (the Pi) and with `@noble/hashes` otherwise; both give the same digest.
- On Windows, Minima's RPC headers end in `\r\r\n` (its own `\r` for `rpccrlf` plus Java's `\r\n` line separator),
  which Node 24 rejects. The app starts Java with `-Dline.separator=\n`, so the node writes the same bytes as on Linux.
- Each installer carries a Java runtime for its platform (mac-arm64, mac-x64, win-x64).
- Minima Core has no tagged releases; its jar is committed to the repository. Each Minima version bump updates the
  image digest in `docker-compose.yml` and the commit and sha256 in `desktop/runtime.lock.json`, which must name the
  same jar. The jar is Apache-2.0, so the installer must include its licence notice.
- Code signing needs an Apple Developer ID and a Windows signing certificate; both are paid and approved separately.
- The `Secure` session cookie needs the window to reach the backend from a secure origin; the first spike settles
  how.
- Preventing sleep costs battery on laptops, and a machine that is off or has quit the app is `publisher_offline` to
  buyers.
- Some device data is unavailable without extra privileges, such as temperature on Apple Silicon and on Windows
  without administrator rights.
- A Minima node already running on the user's machine can clash with the bundled node's ports.

## History

- 2026-12-11: Windows spike: Minima RPC is protected by a generated password instead of a loopback binding; the Minima
  jar comes from a pinned `minima-core` commit; `better-sqlite3` 13 removes the per-platform rebuild.
- 2026-12-11: Windows spike testing: SHA3 falls back to `@noble/hashes` under Electron; Java runs with a `\n` line
  separator so Minima's RPC responses are valid HTTP.
- 2026-12-11: The desktop publisher comes from the Pi's pinned image instead of a separate build from the delivery
  repository.
- 2026-12-11: The device catalogue is chosen per platform; Device System Data adds CPU load, GPU, disk, battery and
  network link readings from `systeminformation`.
- 2026-12-11: On desktop the backend sees the PC's real addresses, including public IPv6; Device System Data never
  collects public IP addresses, and adds the hostname and local addresses only when a source opts in.
- 2026-12-14: Minima backups: the backend's backups folder is configurable (`MINIMA_BACKUPS_DIR`). Minima resolves the
  `backups/` path in backup and restore commands against its working directory, so the desktop app runs the node in
  its data folder and points the backend at that folder's `backups`.
- 2026-12-14: Windows installer: electron-builder NSIS, per-user and without admin rights, built from the root
  version. It quits a running app with `--quit` and waits for Minima to stop, instead of electron-builder's default of
  ending the process, and keeps the app data on uninstall. It is unsigned until a code-signing certificate is chosen.
- 2026-12-14: Node lifecycle without Docker: the desktop app restarts Minima when it exits, as `unless-stopped` does
  on the Pi, and reports each start and exit to the backend over the parent port. `minima.node-process.ts` gives
  restart, resync and node state the same facts (restart count, start time, running) from Docker on the Pi or from
  these reports on desktop, so ADR 0001's cycle detection works unchanged. Pi-only screens (update agent, uninstall
  command, container telemetry) are hidden on desktop, and Feedback reports the installer's build version.
- 2026-12-14: Code signing: free signing through SignPath Foundation's open-source program, which requires every
  bundled component under an OSI license (the marketplace publisher is now public and MIT) and signing requests from
  a GitHub-hosted build. The `Desktop installer (Windows)` workflow builds the unsigned installer on release tags or by
  hand and uploads it as the artifact SignPath signs. Windows shows SignPath Foundation as the publisher; each release
  is approved for signing by hand.
- 2026-12-15: Auto-update through electron-updater and GitHub Releases, built but switched off until the installer
  is code signed.
- 2026-12-15: The Minima node starts without stdin, as in the Pi's container. Minima's console reader otherwise kept
  the JVM alive after the node stopped itself (quit, resync), so Restart fell back to a forced restart after 5 minutes
  and a resync never recovered.
- 2026-12-15: macOS disk images for Intel and Apple Silicon, built on a GitHub-hosted Mac for each release; signed
  ad-hoc only until there is an Apple Developer ID for signing and notarization, which also needs the hardened runtime
  and entitlements for the bundled Java runtime.
- 2026-12-21: SignPath Foundation declined the project for now (too little public adoption). Windows signing moved to
  Azure Artifact Signing under the company's own name, through OpenID Connect from a GitHub environment.
- 2026-12-21: First signed release (0.50.0, publisher Minima AG) verified; auto-update switched on.

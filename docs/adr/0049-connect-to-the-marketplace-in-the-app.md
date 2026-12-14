# 0049: Connect to the Marketplace in the App

**Status:** Accepted
**Date:** 2026-12-08

## Context

Edge Studio read the marketplace address and installation key only from its environment (ADR 0045), and the
installer started the marketplace publisher only when both were set (ADR 0046). Connecting a seller meant editing the
installer's environment file and running the installer with sudo. On the production Pi on 2026-12-08 that took a
terminal session and a second operator. A seller can't be expected to do it.

## Decision

- **Connect in the app.** An admin pastes the key on the Marketplace page. The backend checks it with the marketplace
  (a listings request) and saves it only if the marketplace accepts it. It goes in the `settings` table, encrypted
  with `APP_SECRET`, and is never sent back. **Disconnect** removes it.
- **The environment wins.** When `MARKETPLACE_INSTALLATION_KEY` is set, it is used and the page shows the connection
  read-only, so headless installs behave as before.
- **The publisher always runs.** The installer always enables the `marketplace` profile and generates the delivery
  secret. While Edge Studio is not connected, the publisher gets an empty configuration and no marketplace address.
  Every access check then fails, so nothing is served. Once Edge Studio is connected, the publisher gets the address
  in its configuration (`marketplaceUrl`) within a minute.
- **A new key or a disconnect drops the relay credential**, so the publisher gets the new seller's credential, or none.

## Alternatives considered

- **Restart Compose from the backend to start the publisher on connect.** Rejected: the backend can't control Compose
  without the host agent, and an idle publisher costs little.
- **The app's connection wins over the environment.** Rejected: one install would have two sources of truth, and an
  install configured by automation could be changed silently in the app.

## Consequences

- Losing the database, or `APP_SECRET`, loses the key. The operator issues a new one, as with a lost environment file.
- Every install runs the publisher container, idle until connected.
- The publisher image must be able to take the marketplace address from Edge Studio (delivery repository). It is
  pinned by digest as before.

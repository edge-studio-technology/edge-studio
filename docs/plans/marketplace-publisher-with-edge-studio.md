# Marketplace Publisher With Edge Studio Plan

**Status:** In progress
**Created:** 2026-12-03
**Goal:** A seller who connects Edge Studio to the marketplace can sell files and streams and deliver quests, with no
publisher installation, configuration file or secret to set up by hand.

Decision record: [ADR 0046](../adr/0046-ship-the-marketplace-publisher-with-edge-studio.md). Found by live testing
(adjustment A5 in `edgeMarketPlace/docs/LIVE-TESTING.md`).

## Open questions (recommended answers assumed below)

1. **File listings in the first version?** Streams, sources and quest deliveries can be derived from Edge Studio's
   data, but a file listing needs a file chosen in Edge Studio. *Recommended:* yes, add a file upload to the listing
   form, stored in Edge Studio's data folder beside `marketplace-deliveries`.
2. **How long may the relay trust a credential check?** *Recommended:* 60 seconds for a valid answer, nothing for an
   invalid one, matching the 60 s revocation limit used elsewhere (TC-FR13-28).
3. **Which image tag does a source install use?** *Recommended:* a digest pinned in `docker-compose.yml`, bumped by a
   PR, exactly like the Minima image (#212).

## Progress

- [x] 1. Delivery: publish the publisher image (delivery `d8e2d56`; image private until an org admin makes it public)
- [x] 2. Marketplace: issue relay credentials (marketplace `8dde649`)
- [x] 3. Delivery: relay checks credentials with the marketplace (delivery `a9b1b23`, marketplace `4649652`; live on the development PC)
- [x] 4. Edge Studio backend: publisher configuration endpoint (this change)
- [x] 5. Delivery: publisher reads its configuration from Edge Studio (delivery `5898eb6`)
- [x] 6. Edge Studio: file upload for file listings (this change; folder mounted by the publisher at `/listing-files` in step 7)
- [x] 7. Edge Studio: `publisher` service, installer and release Compose (this change). Installer-based installs use `docker-compose.yml` (plus `docker-compose.release.yml` for releases); the separate Docker Desktop package is a template in `scripts/release/build-docker-compose.mjs`; the publisher is in both. Its image is pinned by digest in both files (not the signed manifest), like the Minima image
- [ ] 8. Migrate the development Pi and retire the hand setup
- [ ] Verification

## Changes

Each step leaves every repository working; older configurations keep working until step 8.

1. **Delivery repo, image.** New workflow `edgeMarketPlaceDelivery/.github/workflows/image.yml`: on pushes to `main` build the existing
   `Dockerfile` for `linux/arm64,linux/arm/v7,linux/amd64` and push `ghcr.io/edge-studio-technology/edge-marketplace-publisher`
   with the commit as tag; print the digest. No code change.
2. **Marketplace, relay credentials.** In `edgeMarketPlace/src/installations.ts` add `POST /api/integration/relay-credential`
   (installation key): creates or rotates the installation's relay secret, stores its hash on `installations`
   (new column, added on open like `review_reason`); the base image moved to Node 22 because Node 24 has no arm/v7, returns `{ relayUrl, publisherId: <seller id>, secret }`.
   Add `POST /api/delivery/relay-auth` for the relay (authenticated with a new `RELAY_SERVICE_TOKEN`): answers whether a
   publisher id and secret belong to an active installation. Tests: issue, rotate, revoked installation refused,
   wrong secret refused, missing service token refused.
3. **Delivery repo, relay.** `createRelay` takes `checkPublisher(id, secret): Promise<boolean>` instead of the fixed
   `publishers` map; `edgeMarketPlaceDelivery/src/relay-main.ts` implements it with the marketplace call and a 60 s cache of valid answers. Keep
   `RELAY_PUBLISHERS` as an optional fallback so the current stack keeps working. Tests in `edgeMarketPlaceDelivery/test/relay.test.ts`: valid,
   invalid, revoked after cache expiry, marketplace unreachable (cached valid still accepted, unknown refused).
4. **Edge Studio backend, configuration endpoint.** In `backend/src/features/marketplace/` add
   `GET /api/marketplace/delivery/publisher-config` on `marketplaceDeliveryRouter` (delivery secret): fetches and caches
   the relay credential from step 2, and returns `{ relay, sources, streams, files }` built from the installation's
   listings (stream listing → its source; file listing → its stored file and fingerprint). Quest deliveries stay in
   `quest-deliveries.json` (#209). Tests beside `marketplace.routes.test.ts`.
5. **Delivery repo, publisher.** `edgeMarketPlaceDelivery/src/publisher-main.ts`: when `EDGE_STUDIO_URL` and the delivery secret are set and no
   `DELIVERY_CONFIG` file is given, load the configuration from step 4 at start and every 60 s (new listings appear
   without a restart), and start the relay agent with the returned credential. Keep `DELIVERY_CONFIG` for standalone
   use. Tests with a fake Edge Studio.
6. **Edge Studio, file listings.** `ListingWizard.tsx` and a backend upload route: choosing "Dataset/File" asks for
   the file; the backend keeps it under `DATA_DIR/marketplace-files/`, fingerprints it (SHA3-256, reusing
   `sha3HashHex`) and serves it to step 4. The publisher mounts that folder read-only.
7. **Edge Studio, installation.** `docker-compose.yml`: `publisher` service, profile `marketplace`, image pinned by
   digest, `EDGE_STUDIO_URL=http://backend:3000`, the delivery secret, the marketplace CA, read-only mounts of
   `marketplace-deliveries` and `marketplace-files`, loopback-only port. `install.sh`: generate
   `MARKETPLACE_DELIVERY_SECRET` when empty; add the `marketplace` profile when the marketplace is configured. Release
   workflow and manifest: carry the publisher digest. Update README, runtime configuration docs and ADR 0045's
   delivery section.
8. **Migration.** On the development Pi: install the new Edge Studio, stop and remove the standalone publisher, keep
   its test files by uploading them through the listing form, and switch the central relay to marketplace-checked
   credentials (remove `relay-publishers.local.json`). Update `edgeMarketPlaceDelivery/docs/PUBLISHER-COMPOSE.md` to say it is for development
   and sellers without Edge Studio.

## Success criteria

- A Pi with only Edge Studio installed (marketplace address and installation key given to the installer) shows its
  publisher healthy with `relay: connected`, without any file edited by hand.
- A new stream listing comes online and streams to a subscriber; a new file listing (uploaded in Edge Studio) downloads
  with the listed fingerprint; an accepted quest delivery downloads; none needs a publisher restart.
- Revoking the installation in the marketplace stops relay polling within 60 s; a new installation key restores it.
- The relay has no `relay-publishers` file.

## Verification

- Delivery: `npm test`, `npm run typecheck`, `npm run build`; image workflow run shows the digest for all three
  platforms.
- Marketplace: `npm run typecheck`, `npx vitest run test/unit test/integration test/system`.
- Edge Studio: `npx vitest run tests/features/marketplace` (backend and frontend), `npm run typecheck`,
  `npm run lint`, `node scripts/dev/check-docs.mjs`, `docker compose --env-file .env.example --profile marketplace config`.
- Live, per `edgeMarketPlace/docs/LIVE-TESTING.md`: fresh install on the Pi, then the file, stream, quest and
  revocation checks above.

## Risks and out of scope

- **Release coupling.** A publisher fix ships only with an Edge Studio digest bump; documented in ADR 0046.
- **Marketplace dependency at the relay.** Mitigated by the 60 s cache; an outage longer than that stops relayed
  delivery, as an entitlement check already does.
- **Existing hand-configured publishers** keep working through the `DELIVERY_CONFIG` and `RELAY_PUBLISHERS`
  fallbacks until migrated.
- Out of scope: payout wallet binding (A15), direct (non-relay) delivery addresses, publisher autoscaling.

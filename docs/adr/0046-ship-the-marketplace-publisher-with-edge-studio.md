# 0046: Ship the Marketplace Publisher With Edge Studio

**Status:** Accepted
**Date:** 2026-12-04

## Context

A seller delivers files, streams and quest deliveries through the publisher (delivery service) from the
`edgeMarketPlaceDelivery` repository. On the development Pi it was installed by hand beside Edge Studio: a copied
source folder, `.env.publisher`, `delivery-config.local.json` and a certificate bundle. Three values had to match on
two machines: the publisher id (the marketplace seller id), the relay secret (an entry in the relay's hand-edited
`relay-publishers.local.json`) and the delivery secret (Edge Studio's `MARKETPLACE_DELIVERY_SECRET`). In live testing
on 2026-12-02 two of the three were wrong, buyers got `publisher_offline`, and nothing reported why. A seller cannot be
expected to do this.

## Decision

- **One installation.** Edge Studio's `docker-compose.yml` gets a `publisher` service under a `marketplace` profile.
  The installer enables the profile when `MARKETPLACE_URL` and `MARKETPLACE_INSTALLATION_KEY` are set, and generates
  `MARKETPLACE_DELIVERY_SECRET` like its other local secrets.
- **A published image.** The delivery repository builds a multi-architecture image to GHCR in its CI. Edge Studio
  pins it by digest, in `docker-compose.yml` for source installs and in the signed release manifest for releases, the
  same way as its own images. Edge Studio never builds the publisher from source.
- **Edge Studio configures the publisher.** The publisher gets only Edge Studio's internal address and the delivery
  secret. It asks Edge Studio's backend for everything else: the relay address and credential, and which sources,
  streams and files to serve. The backend derives those from its listings, so a seller never writes the mapping by hand.
- **The marketplace issues relay credentials.** Edge Studio's backend asks the marketplace for its relay credential
  with the installation key it already holds (ADR 0045). The marketplace stores only a hash. The relay checks a
  publisher's credential with the marketplace, not with a file, so revoking an installation also cuts off its relay
  access. The publisher id is the installation's seller id by construction.

## Alternatives considered

- **Merge the publisher into Edge Studio's backend.** Removes the extra container and the delivery secret, but moves
  a large, separately tested codebase (FR-16, FR-17 and relay cases) and couples delivery to backend releases.
- **Vendor or submodule the delivery source and build it at install time.** Two copies to keep in step, and slower,
  less reproducible installs on a Pi.
- **Keep the operator-managed relay file.** Leaves one hand-matched secret per seller and no revocation path.
- **Derive relay secrets from a shared key (HMAC of the seller id).** No storage, but no per-installation revocation.

## Consequences

- Selling data needs no manual setup beyond the marketplace address and installation key Edge Studio already takes.
- The delivery repository becomes a release dependency of Edge Studio: a publisher change ships only when Edge Studio
  pins its new digest.
- The relay depends on the marketplace to accept a publisher. It caches a positive answer briefly, so a short
  marketplace outage does not disconnect sellers, and a revocation takes effect within that interval.
- The standalone publisher setup (`compose.publisher.yaml`) remains for development and for sellers without Edge
  Studio, documented as such.
- Implemented in #213–#219 and verified on the development Pi on 2026-12-04 (`edgeMarketPlace/docs/TESTING-HANDOFF-2026-11-30.md`).

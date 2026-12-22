# 0054: Limit Idle and Start-Up Load

**Status:** Accepted
**Date:** 2026-12-22

## Context

A tester reported CPU spikes above 300% at start-up, and machine restarts when Edge Studio started with active
workflows. Two causes of avoidable load were found:

- Minima's console reader keeps calling `readLine()` on an empty stdin and uses about one CPU core permanently. On a
  Pi 5, daemon mode lowered whole-Pi CPU from 1.10 to 0.10 cores (OpenProject #619). On 2026-12-22, two fresh Minima
  1.1.2.31 containers waiting for peers used about 93% of a core without daemon mode and under 1% with it.
- The workflow scheduler started one second after the backend and ran every overdue workflow in the same tick, while
  the node was syncing. Fresh nodes reached 399% CPU during that sync, and most of the sync work observed on a
  restarted node was done about 75 seconds after its start.

The machine restarts themselves were not reproduced.

## Decision

- **Minima runs with `minima_daemon=true`** in both Compose files, the release Compose generator and the desktop app.
  Only typing into the node's own terminal is lost; RPC keeps working, and the node still exits on `quit`.
- **Existing Docker installs move through an installer rerun**, because image-only updates do not recreate `minima`.
- **Scheduled workflows wait 90 seconds after the backend starts.** Workflows overdue at that point start 5 seconds
  apart, or closer when there are many, so that all have started within 60 seconds. Each is held back once; later runs
  keep their normal schedule.
- **Manual, webhook, MQTT and GPIO runs are not delayed.** Holding them back would drop or queue external events.

## Alternatives considered

- **Wait until the node reports it is synced.** Workflows that do not use the node would stop whenever it is offline or
  slow to sync.
- **Start one overdue workflow every 5 seconds until none are due.** Short-interval workflows become due again faster
  than that, so the queue might never empty.
- **Cap Minima's Java heap.** Deferred: a 768 MB heap handled a first sync, but not yet a large catch-up, and too low a
  cap could crash the node.

## Consequences

- Scheduled readings are missing for up to 90 seconds, plus the spread, after each backend start, including updates.
- A restart of the node alone does not delay workflows, because the backend keeps running.
- The sync itself still uses several cores and its memory is not capped.

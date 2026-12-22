# 0054: Run Minima in Daemon Mode

**Status:** Accepted
**Date:** 2026-12-22

## Context

A tester reported CPU spikes above 300% at start-up, and machine restarts when Edge Studio started with active
workflows. The restarts were not reproduced.

Minima's console reader keeps calling `readLine()` on an empty stdin and uses about one CPU core permanently. On a
Pi 5, daemon mode lowered whole-Pi CPU from 1.10 to 0.10 cores (OpenProject #619). On 2026-12-22, two fresh Minima
1.1.2.31 containers waiting for peers used about 93% of a core without daemon mode and under 1% with it.

Fresh nodes also reached 399% CPU during their first sync. That load comes from the node, not from workflows.

## Decision

- **Minima runs with `minima_daemon=true`** in both Compose files, the release Compose generator and the desktop app.
  Only typing into the node's own terminal is lost; RPC keeps working, and the node still exits on `quit`.
- **Existing Docker installs move through an installer rerun**, because image-only updates do not recreate `minima`.
- **Scheduled workflows resume as soon as the backend starts**, including overdue ones.

## Alternatives considered

- **Delay scheduled workflows for 90 seconds after start-up and spread out overdue ones.** Shipped in 0.53.0 and
  removed: every restart and update lost up to 2.5 minutes of readings, with no measurement showing that workflows
  cause the start-up load.
- **Cap Minima's Java heap.** Deferred: a 768 MB heap handled a first sync, but not yet a large catch-up, and too low a
  cap could crash the node.

## Consequences

- Overdue workflows can start together while the node is syncing.
- The sync itself still uses several cores and its memory is not capped.

## History

- 2026-12-22: Removed the start-up delay and spreading of scheduled workflows; renamed from "Limit Idle and Start-Up
  Load".

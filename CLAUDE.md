# CLAUDE.md

> **Sync notice:** This file is a duplicate of `AGENTS.md` (and `.claude/rules/` duplicates `.agents/rules/`), kept for tool compatibility — some tools read `AGENTS.md`/`.agents/`, Claude Code reads `CLAUDE.md`/`.claude/`. Cursor reads `.cursor/rules/` instead: this file's content maps to `.cursor/rules/index.mdc` (behavioral guidelines + rules index, `alwaysApply: true`), and each `.agents/rules/*.md`/`.claude/rules/*.md` has a body-identical `.cursor/rules/*.mdc` counterpart (with `globs`/`description` frontmatter added so Cursor only loads what's relevant). When you change one, apply the identical change to its counterparts in the same commit. Do not let them drift.

Behavioral guidelines to reduce common LLM coding mistakes.
Merge with project-specific instructions as needed — see Project Rules below.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:

- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:

- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

---

## Project Rules

Read the rules relevant to the area you're working in before editing:

| Doc | Covers |
|---|---|
| [.claude/rules/project-shape.md](.claude/rules/project-shape.md) | Architecture, core principles, what to read before editing |
| [.claude/rules/backend.md](.claude/rules/backend.md) | Backend feature folders, route/schema conventions, auth rules |
| [.claude/rules/frontend.md](.claude/rules/frontend.md) | Frontend feature folders, API usage, styling conventions |
| [.claude/rules/cli.md](.claude/rules/cli.md) | CLI conventions and constraints |
| [.claude/rules/minima.md](.claude/rules/minima.md) | Minima RPC command rules |
| [.claude/rules/integritas.md](.claude/rules/integritas.md) | Integritas stamping/proof rules |
| [.claude/rules/data-sources.md](.claude/rules/data-sources.md) | Data source types and rules |
| [.claude/rules/automation.md](.claude/rules/automation.md) | Automation workflow rules |
| [.claude/rules/docker.md](.claude/rules/docker.md) | Docker / Raspberry Pi deployment rules |
| [.claude/rules/update-agent.md](.claude/rules/update-agent.md) | Update Agent service rules |
| [.claude/rules/testing.md](.claude/rules/testing.md) | Coverage criteria and unit test conventions |
| [.claude/rules/verification.md](.claude/rules/verification.md) | Commands to run before finishing changes |
| [.claude/rules/documenting-work.md](.claude/rules/documenting-work.md) | Task summaries, doc updates, changelog policy |
| [.claude/rules/adr.md](.claude/rules/adr.md) | Where decision rationale goes (not changelog/comments/commits) |

Also see `docs/PROJECT.md` (goals/constraints), `docs/TASKS.md` (current work), and `SECURITY.md` (security policy).

## Project

Edge Studio is a Raspberry Pi application, installed with one command and run with Docker Compose, that captures device and sensor data, runs automation workflows, and stamps proofs with Integritas on Minima; it is for operators on a local network and for contributors extending it.

## Agent priority

Instructions here, the project rules above, and the project's skills win over default behavior.
Check for a matching skill before acting.

## Sources of truth

In priority order. When two disagree, the higher one wins.

1. `docs/context/`: project docs (goals, domain, architecture, security).
2. The ticket and its reviewed plan (`docs/plans/`).
3. `docs/adr/`: architecture decision records.
4. API contract: none; routes are registered in `backend/src/app.ts`.

## Structure

- `backend/`: TypeScript/Express API, SQLite, schedulers, Minima and Integritas integration.
- `frontend/`: React/Vite/Tailwind UI, served by nginx.
- `update-agent/`: separate service that applies signed updates.
- `host-agent/`: root-owned host agent for allowlisted hardware actions.
- `camera-helper/`, `sensor-helper/`, `display-helper/`: opt-in host-side Python helpers.
- `bin/edge-studio`: operational CLI; `install.sh` and `uninstall.sh`: Pi installer.
- `docker/`: extra service config (Mosquitto); `docker-compose*.yml`: service topology.
- `scripts/`: dev checks (`scripts/dev/`) and release tooling (`scripts/release/`).
- `docs/`: project docs, ADRs, plans and guides; index in `docs/README.md`.
- Loop parts (`.integritas/stack.json`): `backend`, `frontend`, `update-agent` (node-ts), `repo` (root scripts/docs checks, node-js), `helpers` (Python host helpers).

## Commands

Defined in the root `package.json`; `npm install` also installs `backend`, `frontend` and `update-agent`.

- Dev: `npm run dev`
- Lint (includes the docs drift check): `npm run lint`
- Typecheck: `npm run typecheck`
- Test: `npm test`; with coverage thresholds: `npm run test:coverage`
- Everything CI runs: `npm run check`
- Build: `npm run build` and `npm --prefix update-agent run build`

The loop runs only the per-part commands in `.integritas/stack.json`. The full pre-finish list is in the verification rule.

## Harness

This project uses the Integritas loop (`integritas-loop` plugin).

- Commands: every install, test, lint, typecheck, and build command lives in `.integritas/stack.json`, per part, run from the part's `dir`. Use those commands and never guess others. To change a command, edit that file (or rerun `harness-init`).
- The architecture repo (`architecture_repo` in `.integritas/stack.json`, if set) holds the original specs and docs. Read it for reference; never edit it from here.
- The loop selects individual local, GitHub or OpenProject tickets through `prepare-run`, without requiring nesting or GitHub copies. Workflow preferences and plan destination live in `.integritas/settings.json`; optional personal overrides are Git ignored. Local backlog tickets are `.integritas/backlog/<ID>.json`. Plans and selected-run state live in `.integritas/runs/<ID>/`. Existing parent/sub-issue runs keep their legacy workflow. Explicitly starting a specific prepared run authorizes its current passed plans by default. Preparation alone does not authorize building. Issue comments never authorize work. Legacy `approvals` settings are ignored; client permissions and independent review still apply. Material plan/ticket changes need renewed direction; missing/failed review blocks work.
- Comments and PRs from the loop start with "Integritas loop" and carry a hidden `<!-- integritas-loop -->` tag. Agents never write `approved`.
- Everything the harness owns lives in `.integritas/`: shared setup (`stack.json`, `settings.json`, `backlog/`) is committed; `.integritas/.gitignore` keeps private files out of Git (`.env`, `settings.local.json`, `runs/`, `tmp/`, `logs/`, `queues/`, `model-attempts/`). Project docs stay in `docs/context/`.
- Each run's `feature_list.json` and `.integritas/runs/<ID>/progress.md` are under `.integritas/runs/<ID>/`, private and never committed. Only the loop edits active run state. After a harness update, run `harness-upgrade` if the loop asks for it.
- A run works on `integritas/run-<date>`, with one feature branch and PR per ticket, records each implementation when its feature PR merges into the run branch, keeping source tickets open until final human merge, and ends with one PR into `dev` for human review. Use `Closes #<parent>` only when every selected ticket is done; otherwise use `Part of #<parent>` and keep unfinished work open. Include a compact ticket/result table, verification results, and blockers. Do not generate separate detailed reports. Programmatic run logs stay local and Git ignored; never upload or link them on GitHub.
- Never commit on, push to, or merge into `dev` directly.
- Changelog without release-please: during a run, the loop folds each successfully merged feature or fix section into `[Unreleased]` on the run branch; other branch sections and released versions stay unchanged.
- Wiki policy: `.integritas/stack.json` owns `wiki.enabled`, `wiki.backend` (`local` or `github`), and `wiki.path` (default `wiki`). Enabled means maintain affected source pages in the same PR; disabled skips automatic wiki work; absent keeps existing guide behavior. Use `/integritas-loop:wiki create` (Codex: `$integritas-loop:wiki create`) to initialize explicitly, or `wiki update` to refresh. GitHub publication uses merged source only during authorized post-merge work, never during the loop. Missing guides/settings need a visible follow-up, not silent scaffolding.
- Harness autonomy defaults to `off`; shared/personal settings and explicit per-run overrides can select `smart` or `full`. Follow the loop's autonomy policy. A setting never starts work or bypasses review, client permissions, revision checks or human final merge. Preserve custom shared/personal settings and private run state during harness updates.

## Conventions

- Code: TypeScript in `backend`, `frontend` and `update-agent`, Python for host helpers; feature folders under `backend/src/features/` and `frontend/src/features/`; Vitest tests mirror source files under each package's `tests/`; ESLint and Prettier; device and integration names follow the data-sources rule. Function/method names should explain the action or result; comments explain non-obvious reasons. Apply changes within the requested scope.
- Human guide: `README.md` and `docs/README.md`. Update affected usage, setup, configuration, and operation pages alongside behavior changes. Link to authoritative sources; keep plans and run evidence in their own locations.
- Commits: Conventional Commits, one subject line, no body (`docs/guides/releases.md`). Work by an AI agent gets a `Co-Authored-By:` trailer for it.
- Changelog: release-please generates `CHANGELOG.md`; never add entries by hand. PR titles become its lines.
- Decisions: `docs/adr/`. The "why" doesn't go in commits or comments.
- Work tracking: OpenProject. Branches: `type/<ticket-id>-short-slug`; feature PRs target `dev`.

## Release

- Version files: root `package.json` and `.release-please-manifest.json`, both bumped by release-please; never bump by hand.
- Extra steps: `docs/guides/releases.md` (review the release PR, promote `dev` to `main` with a merge commit, merge `main` back into `dev`).

## Never

- Start paid or quota-limited builds or deploys (app store builds, store submits, cloud deploys) without explicit approval each time.
- Commit secrets or `.env` files.

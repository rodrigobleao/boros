# 0041. An out-of-band watchdog supervises the heart

- Status: accepted
- Complements: [0014](0014-boros-repairs-itself.md) (does not supersede it)
- Date: 2026-12-08

## Context

Everything that recovers boros runs inside the heart or at its boot (ADR 0014's deploy guard, ADR 0040). A heart that
hangs, crash-loops, waits for an unmounted volume, fills the disk or cannot open its database recovers nothing and
may tell nobody, against the principle that boros recovers by itself (ADR 0028).

## Decision

A separate **watchdog** process (`apps/watchdog`, its own launchd agent `dev.boros.watchdog`) supervises the heart.
It uses only Node built-ins, `node:sqlite` and `web-push`, and imports no heart code. It runs from its own pinned
copy under the boros data folder, updated only after a new heart version has been healthy for 24 hours.

**Health contract.** `GET /api/health`, authenticated with the CLI bearer token (ADR 0022). The response is
versioned; its schema is in `packages/shared/src/health.ts`.

**Recovery ladder**, mildest first, each rung for the failure it fits:

1. Restart the heart.
2. Roll back a crash loop to the previous version, never repeating a rollback the deploy guard already made.
3. Unmounted volume: read HEART-73's wait-status file, so a heart waiting for its volume is not treated as broken.
4. Disk below its floor: clean boros temporary folders, and nothing else.
5. Corrupt database: restore a backup, keeping the corrupt copy.
6. Last rung: a sandboxed repair agent, without GitHub credentials (ADR 0004). Its fix is a pull request that merges
   only through review and CI.

**Backups.** The SQLite database is backed up daily and before every update.

**Incidents and notifications.** The watchdog writes each incident to a file; on its next healthy boot the heart
turns them into FIX cards. It notifies the user itself, by Web Push and by a macOS notification.

## Rejected

- **A shell script.** Reading the versioned contract, backing up and restoring SQLite and sending Web Push need
  real code with tests.
- **Recovery inside the heart.** A heart that is hung or cannot start cannot run its own recovery.
- **A CLI named `boros rescue`.** It clashes with ADR 0014's rescue sessions, which are something else.
- **A repair agent with GitHub credentials.** It could push or merge unreviewed code (ADR 0004).

## Consequences

- boros recovers, or says why it cannot, while the heart is down. ADR 0014 stands: its deploy guard and rescue
  sessions work as before.
- A second program and launchd agent to install and keep working. Its pinned copy lags the heart by at least a day,
  so the heart must keep `/api/health` readable by that older copy.
- Sharing no heart code means some logic exists twice.
- Watch the volume case: a copy stored on the volume that is missing cannot start after a reboot, so the data
  folder's location matters to whoever installs the agent.

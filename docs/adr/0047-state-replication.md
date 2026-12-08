# 0047. State replication

- Status: accepted
- Date: 2026-12-08

## Context

All of the heart's state lives in one SQLite file, `state.db`, on the state volume. A lost or deleted file, or a
broken volume, loses every card run, decision, session and pairing. Principle "recover by itself" asks for a copy the
heart puts back without the user, and the Constitution forbids a new major dependency without a decision (Litestream,
a separate binary and service, would be one).

## Decision

The heart replicates `state.db` itself, with Node's built-in SQLite (`node:sqlite`), into `state.replicaDir` on
another disk (default `~/Library/Application Support/boros/replica`):

- every `state.replicaSeconds` (5), when `PRAGMA data_version` or `total_changes()` moved, the online backup API
  writes a whole copy next to the replica and renames it over it, then records the time in `replica.json`; at a clean
  stop it checkpoints the WAL and replicates once more;
- at boot, before the database is opened, a missing `state.db` is restored from the replica, or from the newest
  snapshot when the replica fails `PRAGMA quick_check`; leftover WAL files are moved aside, never applied;
- once a day a `VACUUM INTO` snapshot goes to `snapshots/state-YYYY-MM-DD.db`, kept `state.snapshotDays` (7);
- `boros doctor` shows the lag: how much newer the database's last write (file or WAL mtime) is than the last
  replication.

## Consequences

- A restore loses at most the last few seconds of changes, or everything since the last clean stop's copy when the
  heart could not reach the replica's disk (doctor shows the lag growing).
- Each replication copies the whole database: fine at the heart's size (megabytes); a much larger database would
  want WAL shipping instead.
- Deleting `state.db` on purpose no longer starts over: the replica folder must go too (docs/operations.md).

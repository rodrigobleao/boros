# 0061. Release numbers are MAJOR.STABLE.DAILY; migrations are additive

- Status: accepted
- Supersedes in part: [0042](0042-boros-runs-tagged-releases.md) (the versioning: a semantic version derived from the
  Conventional Commits)
- Date: 2026-12-09

## Context

ADR 0042 numbered releases with semantic versioning from the commits: any `feat!` bumped major, any `feat` minor. A
tool that releases every day moved its major number on commit wording, and no number said which release was proven.
Rolling back also assumed every older release still runs on the database the newer one migrated.

## Decision

Versions are **MAJOR.STABLE.DAILY**, and the commits only decide whether to release (a `feat`, `fix` or `perf`).

- **DAILY:** a daily or patch release bumps the third number. The first release ever is `v0.1.0`.
- **STABLE:** a daily the heart ran `release.stableAfterHours` (default 96) with no rollback, rescue, failed boot or red
  `main` is promoted: the same commit is tagged with the next second number (`v0.3.5` → `v0.4.0`), its GitHub release
  is marked stable and collects the dailies since the previous stable, and the digest records it, undoable while no
  newer release exists. Two consecutive failing dailies roll back to the newest stable release.
- **MAJOR:** only on the user's command (`boros release major`, or the Settings button with Face ID). The head never
  asks for one on its own.
- The running version is the release tag, or `<latest tag>-dev+<short sha>` outside a release; every `package.json`
  says `0.0.0`.
- **Additive migrations:** a migration adds; dropping or renaming a table or column fails CI unless it is marked
  breaking with the user's decision id (`D-n`). Before a breaking migration the heart backs up `state.db`, and the
  migration becomes the database's **schema floor**: no rollback goes to a release without it. With no such release
  the heart stays on the failing one and tells the user (time sensitive).

ADR 0042's other decisions (the release checkout, when releases are cut, the green gate, the changelog) stand.

## Rejected

- **Semantic versioning from commits (ADR 0042):** the major number would follow commit wording, not the user.
- **Promotion by a manual tap:** a proven release would wait for the user (principles 1 and 5); an undo is enough.
- **Down-migrations:** every rollback would run untested code against live data; additive migrations need none.

## Consequences

A release number says whether it is proven, and the user owns the major number. A schema change that removes
something becomes a decision of the user, with a backup, and narrows how far boros can roll back.

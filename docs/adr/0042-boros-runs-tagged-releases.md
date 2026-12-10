# 0042. boros runs tagged releases; development stays on main

- Status: accepted; superseded in part by [0059](0059-a-failed-release-is-tried-again.md) (a release that fails to load
  is tried again before it is blocked)
- Supersedes in part: [0014](0014-boros-repairs-itself.md) (the heart following `main`: self-update after each merge
  into boros) and [0017](0017-update-when-the-checkout-moves.md) (restarting whenever the development checkout moves)
- Superseded in part by: [0060](0060-release-numbering.md) (the versioning: releases are MAJOR.STABLE.DAILY)
- Date: 2026-12-08

## Context

The heart runs from the checkout boros is developed in (`~/Dev/boros`), so every merge, `git pull` or branch switch
there reaches the running tool. Code that is merged but not yet proven runs at once, no version says what is running,
and whoever works in that checkout can restart or stall boros.

## Decision

The heart runs the newest `vX.Y.Z` tag from its own checkout, `~/.boros/release` (`release/` in the state folder);
`~/Dev/boros` stays on `main` for development. Merging into `main` does not restart the heart: a new release does.

- **boros cuts its own releases:** a semantic version derived from the Conventional Commits since the last tag,
  `CHANGELOG.md` in Keep a Changelog format, a `chore(release)` pull request merged after green CI, then a tag and a
  GitHub release whose notes include the `brain/CHANGELOG.md` section. The first release is `v0.1.0`.
- **When:** once a day, and at once as a patch release when a rescue or `FIX` card merges.
- **Gate:** only from a `main` commit whose checks are all green, so any CI job (the e2e job of HEART-51, later the
  evals) gates releases without a change to the release code.
- **Rollback:** a release that does not stay healthy is rolled back to the previous tag.

ADR 0014's other guarantees now apply to releases: the new code must load before the restart, a version that failed
is never retried, and the boot guard undoes one that does not become healthy. A due release drains and checkpoints
running cards as in ADR 0038.

HEART-50 (release checkout) and HEART-64 (releases) implement this; until they merge, ADR 0014 and 0017 describe
what runs.

## Rejected

- **Running `~/Dev/boros` detached at the tag:** development and the running heart would still share one checkout.
- **release-please:** releases would be driven by an outside GitHub workflow with its own token, not by boros.
- **git-cliff:** one more tool to install for a changelog boros can write from its own commit format.
- **A release after every merge:** the heart would drain and restart all day, and no version would settle.
- **Releases only on `shed`:** a merged fix would wait for the user (principles 1 and 5).

## Consequences

What runs has a version, notes and a known previous version, and work in `~/Dev/boros` no longer touches the heart.
A merged feature reaches the heart up to a day later. A broken release step leaves boros on an old version while
`main` moves on, so release failures must be visible. A change that has to run now must go through a release.

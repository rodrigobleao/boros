# 0077. Patch releases are due from main itself and batched

- Status: accepted
- Supersedes in part: [0042](0042-boros-runs-tagged-releases.md) (the "When" rule: a patch release at once when a
  rescue or `FIX` card merges)
- Date: 2026-12-12

## Context

ADR 0042 cut a patch release at once when a rescue or a `FIX` card merged into boros. Two things went wrong with it:
a fix merged into `main` outside any card (by hand, or by a pull request boros did not run) never made a patch release
due (FIX-226), and a burst of `FIX` cards merged minutes apart cut one release, one restart and one drain each.

## Decision

A patch release is due from boros's `main` itself: the heart looks at the commits since the last `vX.Y.Z` tag (on
every card merge into boros, and every few minutes), and a `fix` or `perf` commit, or any commit touching
`apps/heart/`, makes one due, whoever merged it. Commits already released, and `chore`/`docs`-only commits, do not.

A due patch release waits `release.patchBatchMinutes` (default 60) from the first such commit the heart saw, then goes
out once for every merge in the window. It goes out at once, without the window, for a merged card whose priority is
critical, a rescue, or a commit touching `apps/heart/src/update/**` or `apps/heart/src/pipeline/recovery*` (the same
urgency as a self-update, FIX-128). The board and `boros status` say when the batched patch release goes out.

The daily release, the green-`main` gate and the numbering (ADR 0061) are unchanged.

## Consequences

A fix merged outside any card reaches the heart within the batch window plus a release. A burst of fixes costs one
release and one restart. A plain `FIX` card waits up to an hour longer than before; what cannot wait is marked
critical, or is a change to the update or recovery code.

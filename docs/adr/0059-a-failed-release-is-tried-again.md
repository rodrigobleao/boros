# 0059. A release that fails to load is tried again before it is blocked

- Status: accepted
- Supersedes in part: [0042](0042-boros-runs-tagged-releases.md) (a version that failed is never retried)
- Date: 2026-12-09

## Context

ADR 0042 kept ADR 0014's rule that a version which fails before the restart (install, smoke test, UI build) is never
tried again. On 2026-12-09 the move to v0.1.0 failed its smoke test once with no output at all, most likely a cold
first load that hit the 120 s limit on a busy machine, and v0.1.0 was blocked for good. The same test passed in 4 s
by hand afterwards. One passing failure of the machine left the heart on main until the next release, against the
principle that boros recovers by itself.

## Decision

A release that fails to install, load or build is tried again an hour later, and is blocked for good only after
three failed tries (`RELEASE_TRIES`). This holds for the move from main to the release checkout and for a move from
one tag to a newer one. A failed step says how it ended (exit code, signal, timeout), so an empty output never
leaves the reason blank.

The boot guard is unchanged: a release that does not become healthy after three boots is rolled back and blocked.
Along main, a commit that fails is still skipped until a newer one (main moves on by itself).

## Consequences

- A transient failure costs an hour on the old version instead of a whole release.
- A release that is really broken notifies three times, an hour apart, before it is blocked.
- Tries are counted per tag in the heart's kv (`update.releaseTries.<tag>`); they survive restarts.

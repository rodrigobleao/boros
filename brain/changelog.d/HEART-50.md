### Changed
- The heart runs the newest `vX.Y.Z` release from its own checkout, `~/.boros/release` (ADR 0042): `boros install`
  and `boros upgrade` clone it detached at the newest tag, install it, prove it loads, build the UI and point the
  launchd agent at it. Merging into `main` no longer restarts the heart; a newer tag (semver order) does, after the
  smoke test and the UI build, and a tag that fails or does not stay up is rolled back to the previous one and never
  retried (`release-blocked.json` in the state folder). A heart still running from `~/Dev/boros` moves there by
  itself once a release exists, and says so while none does. `boros status` shows the release the heart runs and the
  newest one available (HEART-50).

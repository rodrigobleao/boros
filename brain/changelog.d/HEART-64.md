### Changed
- Defaults: `release.dailyAt` ("18:00", local HH:MM). boros cuts its own releases (ADR 0042): once a day after that
  time, and at once when a rescue or a `FIX` card merges into boros, only from a `main` commit whose checks are all
  green. The version follows the Conventional Commits since the last `vX.Y.Z` tag (breaking: major, feat: minor,
  fix or perf: patch; the first is `v0.1.0`); a `chore(release): vX.Y.Z` pull request adds the Keep a Changelog
  section to `CHANGELOG.md`, merges after green CI, and its merge commit is tagged with a GitHub release whose notes
  add the brain changes since the last release (`brain/changelog.d` fragments and new `brain/CHANGELOG.md`
  entries). A failed release is a `heart.problem` and is retried; nothing is tagged (HEART-64).

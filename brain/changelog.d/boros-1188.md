### Added

- Nightly grooming runs (HEART-33, ADR 0104): once a night per project, on the first tick inside the sleep period, an
  operator-runbook session follows `brain/protocols/backlog-review.md` and the backlog checklist, acting through the
  guarded card tools; the kill switch and an open breaker stop it with the reason in the digest, and the digest waits
  for it to finish.

### Changed

- `brain/protocols/backlog-review.md` gains the nightly grooming runbook the grooming session follows.

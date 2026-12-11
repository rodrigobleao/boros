### Added

- A kill switch and per-project circuit breakers (HEART-36). `brain/defaults.yaml` gains the `safety` section with the
  breaker thresholds (3 consecutive red CI runs, 2 cards blocked by exhausted review rounds, 3 cards blocked for
  ci_failed, review_exhausted or crash; a 30-minute cool-down doubling up to 4 hours), a `breaker.opened` notification
  at level `active`, and the safety module (`apps/heart/src/safety/**`, the kill switch and the breakers) in boros's
  protected list.

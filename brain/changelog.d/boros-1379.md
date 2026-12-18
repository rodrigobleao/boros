### Fixed

- `slo.board.maxStaleSeconds` defaults to 180 (three `github.reconcileSeconds` intervals) instead of 60: listings land
  60-65 s apart, so a 60 s threshold made about 8% of the minute samples bad and burned the 99% board SLO.

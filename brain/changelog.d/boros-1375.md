### Added

- `slo.shortWindowHours` (default 24) and `slo.shortWindowMinOutcomes` (default 10): each SLO is also measured over a
  short window (boros#1375, ADR 0097).

### Changed

- The error budget policy holds feature cards only while an SLO is burned over its long window and still burning over
  the short one; a burned SLO under target over the last 24 h is recovering and features start. The hold names the
  windows holding it and since when, in `inspect_scheduler` and the digest.

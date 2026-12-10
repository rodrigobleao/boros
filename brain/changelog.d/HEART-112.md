### Added
- Defaults: the `claude-fable` AI and the `rescue` routing role (`[claude-fable, claude-opus]`). A review still
  requesting changes after its last round gets one third round by the rescue AI, then a normal review; failing that,
  the card is blocked for `review_exhausted` with the three rounds in the digest (ADR 0053, HEART-112).

### Changed
- Cards blocked for `review_exhausted` before the rescue round existed are retried once automatically to get it.

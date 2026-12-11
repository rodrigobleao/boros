### Changed

- The card that `retry_card`, `cancel_card`, `update_card`, `promote_card` and `reply_fang` act on may be named by
  `#12`, `repo#12` or its old `AREA-N` id: all resolve to the same card. A bare `#12` that two repositories have, or a
  reference that names no card, is rejected with the reason (`head.md`, `skills/plan-cards`).

### Added
- Defaults: `github.reconcileSeconds` (60): the tick decides from the local card cache and never calls GitHub; each
  project's cards are reconciled with GitHub this often, and at once after boros changes one of its cards (HEART-54).
  Each reconcile first asks whether anything changed: a conditional request on the issues (ETag; a longer
  `x-poll-interval` wins) plus a fingerprint of the board's items and the issue counts, so a card moved on the board
  or a deleted issue is seen within the interval. Only then are the cards listed; they are listed in full anyway
  every 10 intervals.

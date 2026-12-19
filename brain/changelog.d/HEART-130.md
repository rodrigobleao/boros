### Added

- The operator's budget (boros#1455, ADR 0103), settings `feast.operator`: past `turnsPerHour` (12) operator turns in
  the last hour or `tokensPerDay` (2,000,000) tokens in the last 24 hours, incidents wait in a queue and the most
  severe goes first; once a quota window reaches `quotaGuard` (0.9), only flow-stopping incidents wake the operator.
  The operator's wake-up asks it, each turn is charged, and every tick wakes the operator for what waited.
- The operator's blocked-card diagnosis (boros#1455, `brain/runbooks/review-exhausted.md`): a card blocked for
  `review_exhausted` or for a stop boros could not diagnose is retried once on its branch with the operator's
  instruction (what to change, what not to touch, how to know it is done), written from the stop reason, the review
  findings, the CI log and the diff, before the autopilot's rewrite rung; a failed diagnosis falls through to the
  rewrite. It runs in the tick's blocked-card pass, before the ladder; a stop that needs an irreversible step is never
  diagnosed, and a reading cut for length says so.

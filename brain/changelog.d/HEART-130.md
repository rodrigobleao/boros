### Added

- The operator's budget (boros#1455, ADR 0103), settings `feast.operator`: past `turnsPerHour` (12) operator turns in
  the last hour or `tokensPerDay` (2,000,000) tokens in the last 24 hours, incidents wait in a queue and the most
  severe goes first; once a quota window reaches `quotaGuard` (0.9), only flow-stopping incidents wake the operator.
  The operator's wake-up asks it, each turn is charged as it is sent, every tick wakes the operator for what waited,
  and a new incident never takes a room a waiting one as severe could use; a run asks again for a missing report only
  while the budget has room.
- The operator's blocked-card diagnosis (boros#1455, `brain/runbooks/review-exhausted.md`): a card blocked for
  `review_exhausted` or for a stop boros could not diagnose is retried once on its branch with the operator's
  instruction (what to change, what not to touch, how to know it is done), written from the stop reason, the review
  findings, the CI log and the diff, before the autopilot's rewrite rung; a failed diagnosis falls through to the
  rewrite. It runs in the tick's blocked-card pass, after triage and before the ladder, which never rewrites a card
  whose diagnosis waits for the budget; a stop that needs an irreversible step and a card the heart runs itself are
  never diagnosed, nor one whose automatic retry is being prepared; a reading cut for length says so, the retry is
  audited as `retry_card` (digest, undo), and a cancel, a user's retry or an operator stop while it is prepared wins.
  The quota guard reads every runtime the operator's turn may fail over to.

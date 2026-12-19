### Changed

- The head's rules (`brain/head.md`) describe the operator's diagnosed retry (ADR 0103): a card blocked for
  `review_exhausted` or for a stop boros could not diagnose gets one operator turn and a retry with its instruction
  before any rewrite, split or cancel, and the head leaves such a card alone while that diagnosis waits. They also
  describe the operator's budgets (`feast.operator`: `turnsPerHour`, `tokensPerDay`, `quotaGuard`) and say never to
  raise them to hurry the operator unless the user asks (boros#1495).
- The throughput runbook (`brain/runbooks/throughput.md`) sends such a card through the operator's diagnosed retry
  (`brain/runbooks/review-exhausted.md`) before the rewrite rung (boros#1495).

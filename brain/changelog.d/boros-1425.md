### Added
- Defaults: the `pipeline` section, `pipeline.loopBackoff` (1, 2, 4, 8 minutes) and `pipeline.loopLimit` (6): a card
  phase loop (merge and CI, fix and review) that repeats with no new commit, CI run or review result waits longer
  before each round, then blocks the card with cause `no_progress_loop` (boros#1425).

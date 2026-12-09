### Added
- Defaults: `cards.stallMinutes` (20). A fang whose turn shows no progress for that long is nudged once (its turn is
  interrupted and it is asked to continue); after as long again its work is checkpointed on its branch, its slot is
  freed and it is retried automatically on that branch (cause `stalled`). Quota pauses, questions to the user, CI and
  merge waits never count (HEART-66).

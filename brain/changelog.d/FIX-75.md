### Added
- Defaults: `scheduler.updateBatchMinutes` (45): merges into boros are collected this long before the self-update
  drains, so frequent merges restart the heart once per window while cards keep starting; a critical fix, a rescue
  or a change to the update or recovery code applies at once. During the drain, small cards that fit before the
  deadline start (backfill), only cards that cannot end in time are checkpointed, and cards in review are never
  checkpointed (FIX-75).
- Head rules: the pending self-update reads `update batched: applies at HH:MM (N merges)` and backfilled cards say
  why they started (FIX-75).

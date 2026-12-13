### Fixed
- A Ready card above `scheduler.scopeCap` whose split fails no longer starts as it is: it waits until its write scope
  changes, and the head is told once to split it with `update_card` (boros#1152).
- Splitting a card named by its issue (`repo#N`) no longer fails with a UNIQUE constraint on its pieces' ids
  (boros#1152).

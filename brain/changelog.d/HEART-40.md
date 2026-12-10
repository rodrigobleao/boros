### Changed
- Fang and chew protocols: remove every `mktemp -d` folder before reporting (principle 9, HEART-40).
- Defaults: `scheduler.minFreeDiskGb` (5): under it no new card starts; new event `machine.problem`
  (`active`) for environment errors (a full disk, no memory, the network), which never become FIX cards
  (principle 7, HEART-40).

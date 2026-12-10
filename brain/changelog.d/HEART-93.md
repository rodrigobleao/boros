### Changed
- Defaults: `state.replicaDir` (`~/Library/Application Support/boros/replica`), `state.replicaSeconds` (5) and
  `state.snapshotDays` (7). The heart replicates state.db to that folder after each change, restores it from there at
  boot when it is missing, and keeps one `VACUUM INTO` snapshot a day for 7 days (HEART-93, ADR 0047).

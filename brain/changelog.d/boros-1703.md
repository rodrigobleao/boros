### Added

- `lessons.cardsPerDay` and `sweep.cardsPerDay` (default 1): the upkeep cards a project gets per day. One
  consolidation card covers every lesson file due, and one sweep card covers every sweep area due of a repository
  (`defaults.d/lessons.yaml`, `defaults.d/sweep.yaml`, ADR 0117).

### Changed

- `quality.reviewRoundCap` defaults to 5 (was 8). At the cap a card is split like one whose rounds stalled, and a card
  that cannot be split gets one final clean round by the strongest AI before it goes to the digest. A low-risk card's
  fang fixes every round that made progress, and the rescue AI only a late round without progress
  (`defaults.d/quality.yaml`, ADR 0117).
- The replan protocol: a card that cannot be split smaller is answered with exactly one piece, which the heart reads
  as "cannot be split", never as an error (`protocols/replan.md`, ADR 0117).

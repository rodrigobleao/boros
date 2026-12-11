### Added

- Defaults: `scheduler.wavePromoteAt` (3). When the lowest milestone with open work has fewer open cards than this,
  boros promotes the next milestone's near-term backlog cards to Ready by itself, one wave at a time; 0 turns it off
  (HEART-148, ADR 0073).

### Changed

- `head.md`, `skills/plan-cards`: boros promotes by itself every backlog card a Ready card depends on (transitively)
  and the next wave's near-term backlog, through `promote_card`'s path with a comment saying why; the head plans only
  what needs an interview, and is told once about a dependency cycle or a card that cannot be promoted (HEART-148).

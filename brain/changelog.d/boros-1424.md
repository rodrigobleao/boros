### Added

- `scheduler.idleAlertMinutes` (default 15): after this many minutes with free slots, quota and Ready cards but no
  card started, the idle-with-work detector notes it to the head and adds one digest item naming each hold and how
  long it held (boros#1424, ADR 0101).

### Changed

- Scheduler holds declare their remedy, and a hold nothing is fixing degrades to one slot instead of holding every
  card; an eat held only until a known expiry waits instead of finishing (boros#1424, ADR 0101).

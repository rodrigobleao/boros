### Added

- `notifications.routineExpiryDays` (default 7): an open routine digest item (a merged card, an action, a note) older
  than that many days is acknowledged as expired at the next sync or view; an expired action can still be undone.
  Failures, parked cards and decisions never expire.

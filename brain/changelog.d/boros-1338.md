### Added

- Setting `disk.systemEventDays` (default 90): days a system event stays in the event log before it is archived and
  pruned; a change applies at the next prune, without a restart (`defaults.d/disk.yaml`).

### Changed
- Defaults: `disk.budgetGb` (10) and `disk.logMaxMb` (50) for the hourly janitor; new event `disk.cleaned`
  (`active`) when it deletes the oldest leftovers over the budget; new event `disk.low` (`time_sensitive`), so a disk
  under `scheduler.minFreeDiskGb` pushes at any hour while other machine problems stay `active` (principle 9,
  HEART-42, ADR 0029).

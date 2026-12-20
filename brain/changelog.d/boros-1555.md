### Added

- `scheduler.batteryMinPercent` (default 20): on battery under this charge no new card starts and running cards are
  checkpointed and paused until AC power returns or the charge rises above it; the eat state never changes. Running
  on battery with cards under way sends one notification per battery period (boros#1555).

### Added

- `sessions.startsPerMinute` (default 6) and `sessions.maxConcurrent` (default 4) in `defaults.yaml`: every new agent
  session starts through one limiter, so a quota reset or a restart releases queued work a few sessions a minute.

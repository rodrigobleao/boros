### Changed
- Defaults: `scheduler.updateDrainMinutes` is now the drain before a supervisor update and defaults to 10 (was 30).
  A heart-only self-update no longer drains: agent sessions run in the session supervisor and survive the restart
  (HEART-102, ADR 0058).

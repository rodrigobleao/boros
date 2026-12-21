### Added

- Defaults: `scheduler.updateHeadTurnMinutes` (5, at most 30): a self-update that ends Head sessions waits this long
  for a Head turn under way; meanwhile no new Head turn starts, and a message sent then is stored and answered after
  the restart (boros#1717, ADR 0118).

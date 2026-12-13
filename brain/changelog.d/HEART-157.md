### Added

- Heart actions (HEART-157): `restart_heart`, `update_heart`, `run_doctor` and `set_setting` let a head or the
  operator restart the heart through its service controller, move it to the newest release through the self-updater,
  run `boros doctor` with the isolation test, and change one setting, without Face ID. Each is audited in the digest
  with its reason (without undo) and refused, changing nothing, when a precondition fails (`head.md`).
- `operator.restartMinIntervalMinutes` (default 60): a `restart_heart` within that time of the last one is refused
  with the next allowed time.

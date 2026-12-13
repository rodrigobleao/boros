### Added
- Defaults: the `selfConsumption` section (`mode: on`, `eligibleRisks: [low, medium, high]`), which replaces
  `alwaysFeasting`; a settings file with `alwaysFeasting.enabled` loads it as the mode (HEART-15).
- Head: switch self-consumption off and on with `set_setting` of `selfConsumption.mode`, only when the user asks in
  that chat; it applies at the next tick (boros#1204).

### Changed
- Head: the backlog rule names self-consumption among what never starts a backlog card (ADR 0090, boros#1205).

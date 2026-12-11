### Changed

- Card actions (`reply_fang`, `cancel_card`, `close_card`, `retry_card`, `update_card`, `promote_card`, `keep_card`,
  `set_priority`) and `dependsOn` name an existing card by `#12`, `repo#12` or its old `AREA-N` id: all resolve to the
  same card. A bare `#12` that two repositories have is rejected as ambiguous (`head.md`, `skills/plan-cards`).

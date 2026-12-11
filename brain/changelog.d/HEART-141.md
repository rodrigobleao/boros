### Changed

- `dependsOn` names an existing card by `#12`, `repo#12` or its old `AREA-N` id: all resolve to the same card, and the
  scheduler's dependency checks wait for that card. A bare `#12` that two repositories have, or a reference that names
  no card, is rejected with the reason (`head.md`, `skills/plan-cards`).

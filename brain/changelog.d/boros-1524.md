### Changed

- Cards with states, concurrent actions, retries or confirmations define a state-rules table (states, allowed
  transitions, outcome of duplicate, late and failed requests) before code: the head plans it (`skills/plan-cards`,
  `skills/interview`, `head.md`), the fang writes or confirms it first (`protocols/fang.md`) and the reviewer
  checks the code against it (`protocols/chew.md`), ADR 0112.

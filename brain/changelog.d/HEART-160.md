### Changed

- A Ready card's folder glob (`dir/**`) that other Ready or running cards also write is narrowed to concrete files
  (by the card's text, or by the judge) before it can start or reserve files, and a folder glob counts toward
  `scheduler.scopeCap` as the files it matches before a card starts (`head.md`, `protocols/replan.md`,
  `skills/plan-cards`).

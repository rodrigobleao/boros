### Changed
- Head rules and `plan-cards` skill: `update_card` edits a backlog card in place (`title`, `description`, `acceptance`, `dependsOn`, `lane`,
  `priorityCritical`) and takes `priorityCritical` on any unfinished card. A failed action holds back the actions of
  the same message that depend on it; cancellations run after the other card actions, and commands after them
  (ADR 0039, FIX-49).

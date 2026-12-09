### Added
- Conflict protocol (`protocols/conflict.md`): a fang resolves the conflicts left when boros squashes a blocked
  card's branch and rebases it on the default branch, keeping both sides' intent and running the checks; boros
  finishes the rebase and merges only after CI is green on the resolved commit (ADR 0040, HEART-24).

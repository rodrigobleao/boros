### Changed

- Only a card whose step is irreversible waits for the user's approval before its merge: a change to
  `brain/constitution.md`, a data deletion, spending money or publishing outside. Every other card merges without
  waiting, whatever its risk and `quality.approvalRisks`; the approval request and the card's issue say which step it
  is (`head.md`, `skills/milk`, boros#156).

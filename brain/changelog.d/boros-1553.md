### Changed

- A long-term backlog card is never promoted or started by boros (ADR 0108, boros#1553), even when a Ready card
  depends on it: the head is told once which Ready card waits on it, and promotes it only when the user asks
  (`promote_card`, or moving it to `near-term`).

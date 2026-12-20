### Changed

- A long-term backlog card is never promoted or started by boros (ADR 0109, boros#1553), even when a Ready card
  depends on it: the head is told once which Ready card waits on it, and promotes it only when the user asks
  (`promote_card`, or moving it to `near-term`). Both are refused for a long-term card in a turn the user did not
  start. A near-term card reached only through a long-term one is not promoted either, and the Ready card that waits
  holds no other card or wave.

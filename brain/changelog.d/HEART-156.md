### Added

- Head operator actions, part 2 (HEART-156): `reply_reviewer` answers a card's reviewer (chew) that waits for an
  answer, as `reply_fang` answers a fang; it is refused, with the reason, when no reviewer of the card waits, and the
  digest lists it without undo. A reviewer that cannot judge without an answer asks with a `boros-question` block
  instead of its verdict and waits up to the stall time.
- `retry_card` takes an optional `instruction`, which the retried fang's brief carries next to the reason.
- `update_card` sets a card's `version` (its issue's milestone), next to its lane, priority and rank (`head.md`).

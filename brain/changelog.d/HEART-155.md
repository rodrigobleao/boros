### Added

- The head is woken when something waits for a person: a card blocked or in needs_decision, or a project eating (or
  finished) with Ready cards and nothing running, for longer than `detectors.waitingOnHuman.minutes` (15) with no
  automatic retry, quota pause or update pending. The brief names each case's stop reason, recovery plan and what it
  waits for; each case wakes the head once, a FIX card is filed when the heart is the cause, and the digest lists
  what the head did (`head.md`, `defaults.yaml`).

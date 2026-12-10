### Added
- Defaults: `interview.actionRetries` (2): a failed action in an autonomous `lick all` interview goes back to its head
  with the error in a new turn this many times in a row; then the interview leaves its slot, its chat stays open and
  the digest lists the card with why (FIX-25).

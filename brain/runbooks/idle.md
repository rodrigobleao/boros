# Idle with work ready

A project had Ready cards and free capacity, and nothing started (the idle anomaly check).

1. **Diagnose.** Ask the scheduler why (`inspect_scheduler`) and read the eat state (`inspect_eat`) and the economy
   (`inspect_economy`). Name the hold: no eat, a quota pause, the kill switch, a breaker, a dependency, a full scope.
2. **Mitigate.** For a card held with no cause, start it (`boros_bite`). A hold of the eat state (not eating, a
   quota pause) is the user's: say in your report that it should be lifted, and why. A hold with a live cause stays.
3. **Fix.** When the heart held the cards with no cause, or kept a hold after its cause ended, file a FIX card with
   the scheduler's answer as evidence.
4. **Verify.** A card of the project started since you acted (`inspect_cards`), or the hold that remains has a
   cause you named.

Never: bite a card past a hold that still has its cause.

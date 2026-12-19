# Waiting on a human

A card or a chat has waited for a person longer than the detector allows (`detectors.waitingOnHuman`).

1. **Diagnose.** Read what it waits for (`inspect_card`, `inspect_session_messages`): a decision, a tap, an
   approval, a reply. Check whether boros could decide it itself (ADR 0025: the judge decides most questions).
2. **Mitigate.** When boros should have decided, let it: `boros_retry_card` with an instruction that removes the
   question, or `boros_update_card` with the missing fact. An irreversible final step stays with the user.
3. **Fix.** File a FIX card when the wait came from boros asking the user what it may decide (principle 2).
4. **Verify.** The card no longer waits, or what it waits for truly needs the user.

Never: answer for the user a step that cannot be undone, or approve what ADR 0026 still gates.

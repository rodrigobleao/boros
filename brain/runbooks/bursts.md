# A burst of blocked cards

Many cards of one project were blocked within the detector's window (`detectors.bursts`).

1. **Diagnose.** List the blocked cards (`inspect_cards`) and read each one's stop reason (`inspect_card_history`).
   Group them by reason. One shared reason (a broken main, a failing CI job, a missing tool, a quota) is the cause;
   several unrelated ones mean the cards themselves fail.
2. **Mitigate.** For a shared cause, keep more cards from starting into it: lower the priority of the Ready cards
   it would block (`boros_set_priority`), and say in your report that the project should bask. Leave the blocked
   cards as they are: each one's recovery plan retries it.
3. **Fix.** For a shared cause with a code fix, file one FIX card with the stop reasons as evidence. For a cause
   that is already gone (a quota that reset, the network back), `boros_retry_card` the cards it blocked.
4. **Verify.** No card of the project blocked again for the same reason since you acted (`inspect_cards`).

Never: cancel cards to make the burst stop, or retry a card whose reason is still there.

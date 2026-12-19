# Something keeps flapping

A card entered the same status again and again, or the connection kept going up and down, within the window
(`detectors.flapping`).

1. **Diagnose.** For a card, read its history (`inspect_card_history`) and its sessions
   (`inspect_card_sessions`): find what sends it back each time (a retry loop, a review that keeps asking, a
   conflict). For the connection, read `inspect_machine` and the connectivity events (`inspect_logs`).
2. **Mitigate.** For a card in a loop, stop the loop: `boros_update_card` with what it lacks, or `boros_cancel_card`
   when it cannot succeed. For connectivity, act on nothing: the heart queues remote writes while offline.
3. **Fix.** File a FIX card for the loop's cause (a retry rule, the review, the card's scope), with its history.
4. **Verify.** The card stayed out of that status since you acted, or the connection held.

Never: retry a looping card again without changing what it is given.

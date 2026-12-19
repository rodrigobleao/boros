# Any incident without a runbook of its own

Use this when the incident's type has no runbook of its own. Name that gap in your report's fix step.

1. **Diagnose.** Read the incident's summary and evidence, then the events it cites (`inspect_logs`) and the cards
   or sessions it names (`inspect_card`, `inspect_card_history`, `inspect_card_sessions`). Say what the detector saw
   and what caused it, or what you could not find out.
2. **Mitigate.** Act only when harm goes on: a card that fails again and again (`boros_cancel_card` or
   `boros_update_card`). A project that burns quota on doomed work should bask: say so in your report. Otherwise
   act on nothing.
3. **Fix.** File one FIX card (`boros_create_cards`) with the evidence. Its acceptance criteria say how to tell the
   problem is gone, and a second one asks for a runbook for this incident type.
4. **Verify.** Read again what the detector read. Verified only when the problem is no longer there.

Never: restart or update the heart on a guess, or change a setting you cannot name the reason for.

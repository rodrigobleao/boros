# A role's fixed prompt grew

The fixed prompt of one role's sessions grew past the detector's threshold (`detectors.promptGrowth`).

1. **Diagnose.** Compare the role's prompt parts (`inspect_prompt_sizes`): find which part grew (rules, lessons,
   memory, a protocol, the brief) and since when.
2. **Mitigate.** Nothing runs wrong yet: act on nothing, unless the growth spends quota fast enough to block work
   (`inspect_economy`); then say in your report which project should bask.
3. **Fix.** File a FIX or docs card to shrink the part that grew (consolidate lessons, trim a rule file), naming the
   file and its size before and after.
4. **Verify.** Verified only when the card is filed and the growth has a named cause.

Never: delete lessons or rules yourself, or set a setting to hide the growth.

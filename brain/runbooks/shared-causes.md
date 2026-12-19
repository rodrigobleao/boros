# Cards blocked by one system event

Several cards, in any project, were blocked within the window after one system event: a release starting,
connectivity lost, a quota refused or a GitHub budget hold (`detectors.sharedCauses`). The key names the event.

1. **Diagnose.** Read the event the key names (`inspect_logs`) and the blocked cards' stop reasons
   (`inspect_card_history`). Check whether the cause still holds: `inspect_heart` for the release, `inspect_machine`
   for connectivity, `inspect_economy` for quota.
2. **Mitigate.** While it holds, say in your report which projects should bask: the eat state is the user's. A
   release that broke cards is the culprit service's: do not roll it back yourself.
3. **Fix.** Once the cause is gone, `boros_retry_card` each card it blocked. When the heart should have held the
   cards instead of blocking them, file a FIX card saying so, with the events.
4. **Verify.** The retried cards run again, and none blocked again for the same cause.

Never: update or restart the heart to clear a quota or an outage.

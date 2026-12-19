# Throughput collapsed

Cards of a project started during the window and none merged (`detectors.throughput`).

1. **Diagnose.** Read the merge queue (`inspect_merge_queue`), CI (`inspect_ci`) and the started cards' states
   (`inspect_cards`). Find where they stop: waiting for CI, failing review, waiting in the merge queue, or blocked.
2. **Mitigate.** When one step holds every card (a red CI, a queue stuck behind one pull request), retry or cancel
   the one card that holds the queue; when nothing can move, say in your report that the project should bask.
   A started card blocked for `review_exhausted`, or for a stop boros could not diagnose (no recorded cause), goes
   through the operator's diagnosed retry before the rewrite rung (ADR 0103, `brain/runbooks/review-exhausted.md`):
   boros gives it one operator turn after triage, once per card and situation, that reads the stop reason, the
   review findings, the CI log and the diff and retries the card on its branch with an instruction (what to change,
   what not to touch, how to know it is done). Never rewrite its brief (`boros_update_card`), retry it bare or cancel
   it while that diagnosis has not run (its history has no retry with the operator's instruction for that stop).
   Only a card whose diagnosed retry blocked again for the same situation, or whose diagnosis found nothing, goes on
   to the rewrite rung.
3. **Fix.** File a FIX card for the step that fails, with the cards and runs as evidence. When the cause was outside
   boros (a CI service outage) and is gone, retry the cards it blocked (`boros_retry_card`).
4. **Verify.** A card of the project merged since you acted, or the queue moves (`inspect_merge_queue`).

Never: lower review or CI requirements with `boros_set_setting` to let cards merge.

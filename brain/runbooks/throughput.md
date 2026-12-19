# Throughput collapsed

Cards of a project started during the window and none merged (`detectors.throughput`).

1. **Diagnose.** Read the merge queue (`inspect_merge_queue`), CI (`inspect_ci`) and the started cards' states
   (`inspect_cards`). Find where they stop: waiting for CI, failing review, waiting in the merge queue, or blocked.
2. **Mitigate.** When one step holds every card (a red CI, a queue stuck behind one pull request), retry or cancel
   the one card that holds the queue; when nothing can move, say in your report that the project should bask.
3. **Fix.** File a FIX card for the step that fails, with the cards and runs as evidence. When the cause was outside
   boros (a CI service outage) and is gone, retry the cards it blocked (`boros_retry_card`).
4. **Verify.** A card of the project merged since you acted, or the queue moves (`inspect_merge_queue`).

Never: lower review or CI requirements with `boros_set_setting` to let cards merge.

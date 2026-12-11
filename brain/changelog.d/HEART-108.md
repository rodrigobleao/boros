### Added

- Sweep ledger: a fang's small findings (documentation drift, cleanups) are recorded in the project's sweep ledger
  instead of becoming FIX cards. A bug, or a finding that blocks anything, still becomes a card; a finding in a
  documentation file is swept by rule, and one no rule settles goes to the judge, whose reason is recorded. Fangs
  give each finding a `kind` (`bug`, `docs` or `cleanup`); the thresholds are the new `sweep` settings.
- Sweep cards (HEART-125): an area of the sweep ledger with 8 open items, or whose oldest item is 3 days old, gets
  one sweep card of at most 10 items (new `sweep.card*` settings), never while another sweep card of that area is
  open. Its fang fixes each item in a commit naming it (`sweep #<id>`) and reports each item's outcome in the
  report's `sweep` list; the pull request maps items to commits in a checklist. Obsolete and promoted items keep
  their reasons, failed ones return to the ledger, and an item that failed two sweeps goes to the judge (kind
  `sweep-item`).
- Sweep in the digest (HEART-126): the digest shows the open sweep ledger, each item with promote-to-card and
  drop (with a reason) actions, both recorded in the undo log as `promote_sweep_item` and `drop_sweep_item` and
  undoable; and the sweep metrics: findings per card merged in the last 7 days, items per sweep and the share of
  ended items that were obsolete.

# A red main

A red default branch stops the line (FIX-110). The heart reads CI on each repository's default branch every two
minutes, after each merge and whenever a card's CI fails. Where that branch is comes from `git ls-remote` inside the
tick: an origin that does not answer within 30 seconds makes that reading fail, and the tick goes on (FIX-223).

- A failure is first suspected: its failed jobs run again. If they pass, it was a flaky test: a non-critical
  `Flaky CI …` card is filed (Ready with the test files the log names, otherwise in the near-term backlog) and no
  incident opens.
- If they fail again (or no re-run shows up within 15 minutes), the incident opens: one time-sensitive `main.red`
  push, no new card starts on that repository (automatic retries wait too), and a critical fix card is filed with the
  failing jobs' log (on its issue and in its fang's brief) and the commits since the last green main. It starts first,
  by an eat or a bite, beside the slots and past any reservation or shared-file limit.
- While the fix card is being filed, runs or can start, the hold stays whole. Once nothing is fixing main (the fix
  card is done, blocked or cancelled and main is still red), the hold degrades to one slot (ADR 0101, boros#1424): in
  an eating project, one card the red main alone holds starts at a time, and `inspect_scheduler` lists the hold with
  its remedy and `nothing is fixing it now, so it degrades to one slot`.
- A card whose CI fails while main is red is not blocked and is charged no attempt: it waits, then CI runs again on its
  branch rebased on the fixed main.
- If the fix card ends blocked or cancelled, boros reverts the culprit merge (the first commit since the last green
  main whose CI failed) in a pull request `fix/<FIX>-revert-<sha>`. Once its CI passes it waits in the approvals
  panel as the fix card's high-risk merge (`card.high_risk_approval`): it merges only after the user reviews and
  approves it (Face ID), and stays open if main turns green first.
- When main is green again the incident closes: cards blocked during it for `ci_failed` or `conflict` are retried at
  once without spending an attempt, a fix card that had not finished is cancelled, and the digest notes the incident.
- The incident is kept in the state database (`kv` keys `main-health:<project>/<repo>`): it survives a restart.

The scheduler also never lets a reservation (FIX-99) stall the line: one held more than an hour is released, and a
reservation that waits on a card which itself waits on the card held back (a cycle) is broken; both are logged.

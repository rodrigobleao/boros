# A red main

A red default branch stops the line (FIX-110). The heart reads CI on each repository's default branch every two
minutes, after each merge and whenever a card's CI fails. Where that branch is comes from `git ls-remote` inside the
tick: an origin that does not answer within 30 seconds makes that reading fail, and the tick goes on (FIX-223).

- A failure is judged by its cause (ADR 0102). A project failure (the CI classifier says code, or cannot tell) is
  first suspected: its failed jobs run again once. If they pass, it was a flaky test: a non-critical `Flaky CI …` card
  is filed (Ready with the test files the log names, otherwise in the near-term backlog) and no incident opens.
- If a project failure's re-run fails again (or no re-run shows up within 15 minutes), the incident opens: one
  time-sensitive `main.red` push, no new card starts on that repository (automatic retries wait too), and a critical
  fix card is filed with the failing jobs' log (on its issue and in its fang's brief) and the commits since the last
  green main. It starts first, by an eat or a bite, beside the slots and past any reservation or shared-file limit.
- An infrastructure failure in a run that did run (a GitHub 5xx or network failure, a failed setup step, a lost
  runner, a platform cancellation; boros#1449) is not a bug in main and never takes that path: main's failed jobs
  re-run up to `ci.infraReruns` times (default 3), the first at once and each next one after the previous one settled
  (5 minutes, then doubling), with no fix card, no incident and no card held. Once the re-runs are spent and main
  still fails, new cards of that repository wait with the reason `CI infrastructure failing on main`, the digest gets
  a note and the project's head is told; still no fix card is filed and no fang starts, since no code change fixes
  it. The hold lifts by itself when main's CI passes. While an incident is already open, such a failure changes
  nothing: the incident goes on.
- CI that never ran (billing, no runner, no step ran; FIX-97) is not re-run here, since a re-run cannot change it: it
  stays the CI health's incident ([CI that did not run](ci-that-did-not-run.md)).
- While the fix card is being filed, runs or can start, the hold stays whole. Once nothing is fixing main (the fix
  card is done, blocked or cancelled and main is still red), the hold degrades to one slot (ADR 0101, boros#1424): in
  an eating project, one card the red main alone holds starts at a time, and `inspect_scheduler` lists the hold with
  its remedy and `nothing is fixing it now, so it degrades to one slot`.
- A card whose CI fails while main is red is not blocked and is charged no attempt: it waits, then CI runs again on its
  branch rebased on the fixed main.
- If the fix card ends blocked or cancelled, boros reverts the culprit merge (the first commit since the last green
  main whose CI failed) in a pull request `fix/<FIX>-revert-<sha>`. Once its CI passes it waits in the approvals
  panel as a red-main revert approval (`card.high_risk_approval`; ADR 0113 carves incident recovery out of the
  risk-based merge gate): it merges only after the user reviews and approves it (Face ID), and stays open if main
  turns green first.
- When main is green again the incident closes: cards blocked during it for `ci_failed` or `conflict` are retried at
  once without spending an attempt, and the digest notes the incident. What happens to the fix card depends on where
  main turned green:
  - **At the same commit** it was red at, with no new code commit (its CI passed when it ran again, so the failure
    was not the code's): the fix card, unless it is already done or cancelled, is cancelled whatever its status, its
    running fang is stopped, and the cause is stated on the card.
  - At a new commit: a fix card that is ready, blocked or waiting for approval is cancelled; one that is running is
    not stopped and runs to its end.
- The incident is kept in the state database (`kv` keys `main-health:<project>/<repo>`): it survives a restart.

The scheduler also never lets a reservation (FIX-99) stall the line: one held more than an hour is released, and a
reservation that waits on a card which itself waits on the card held back (a cycle) is broken; both are logged.

# 0081. The circuit breaker opens only on a systemic signal

- Status: accepted
- Date: 2026-12-12
- Supersedes: the rule on what opens a circuit breaker in [ADR 0068](0068-kill-switch-and-circuit-breakers.md)
  (the kill switch, the half-open try, the cool-downs and the remote-write gate stand)

## Context

ADR 0068 opened a project's breaker after 3 consecutive red CI runs, 2 consecutive cards blocked by exhausted review
rounds, or 3 consecutive cards blocked for `ci_failed`, `review_exhausted` or `crash`. A red check is not a code
failure: on 2026-12-12 the breaker opened on three red runs of which only FIX-229's was one. SWEEP-1's run was red
because two of its jobs were cancelled (the aggregate `CI passed` job failing only because of them) and HEART-158's
failed on tests already known flaky. One card failing again and again counted once per run, so a single stuck card
could open the breaker alone, and every new card waited 30 minutes or more for nothing.

The CI classifier (FIX-97, `ci/classify.ts`) already tells infrastructure, cancelled and flaky runs from code
failures, and the CI record (FIX-139) knows which tests are flaky or quarantined.

## Decision

The breaker counts a red run only when the CI classifier calls it a code failure, read from the same verdict the
card's run acts on (the runner's CI gate passes each verdict to the safety module, so GitHub is not read twice).
Infrastructure, cancelled or superseded runs, flaky runs and code failures made only of known-flaky or quarantined
tests never count. A card's code failures count once, as one entry per card kept for `safety.breakers.windowMinutes`
(default 60) from its last failure; its green CI or its merge removes it.

The breaker opens only on a systemic signal:

- code failures on at least `safety.breakers.codeFailureCards` distinct cards (default 3) within the window;
- the same failing test on at least `safety.breakers.sameFailureCards` cards (default 2) within the window (failures
  that name only a job and a step are not "the same": two cards failing the same test shard prove nothing);
- main red (FIX-110's incident, told by its one `main.red` notification): the breaker opens half-open at once, since
  the incident's critical fix is the only card a red main lets start; it is the one try, its merge closes the
  breaker, its failure reopens it for the full cool-down.

Blocked cards, exhausted review rounds and crashes no longer open a closed breaker; any block of the half-open try
still reopens it with double the cool-down. The settings `redCiRuns`, `reviewExhaustedCards` and `blockedCards` are
removed (an older settings file that still has them loads; they are ignored).

## Consequences

- One failing card, cancelled CI or a known-flaky test no longer stops every other card of the project.
- A project whose cards keep failing review or crashing is no longer slowed by the breaker; the blocked-card burst
  detector (HEART-129) still reports it.
- The breaker's count lives in its `kv` entry (`safety.breaker.<project>`, field `failures`); a breaker stored before
  this change keeps its state and starts with no failures.

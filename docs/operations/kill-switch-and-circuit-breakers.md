# Kill switch and circuit breakers

Two brakes on the orchestrator (HEART-36). Both are kept in the state database (`kv` keys `safety.kill` and
`safety.breaker.<project>`), survive a restart, and each engage, release, opening and closing is a note in the
project's digest. `GET /api/safety` returns the global and per-project kill switches and each project's breaker
(state, cause, opened at, half-open at).

**Kill switch** (the user's brake):

- `boros kill <project>` engages a project's kill switch: its running cards' agent turns are interrupted within one
  tick and each card goes back to Ready, its work committed on its branch and its worktree kept. No card of the
  project starts (tick, bite, retries, resumes), and the head's card actions in that project are refused with the
  reason in the chat.
- `boros kill` (no project) engages the global one: the same for every project, and every remote write is refused
  with `kill switch engaged`: no push, pull request, merge, comment, issue write, CI rerun or release reaches GitHub or
  a git remote. Board status moves still go through, so stopped cards show as Ready.
- `boros revive [project]` releases it: the next tick starts the stopped cards again on their existing branches (a
  project that was eating keeps eating).
- From the app: `POST /api/safety/kill` with `{ "project"?: "<slug>", "engaged": true | false, "reason"?: "…" }`.

**Circuit breakers** (boros's own brake, thresholds in `safety.breakers` of the settings):

- A project's breaker opens only on a systemic signal ([ADR 0081](../adr/0081-breaker-systemic-signal.md)):
  - code failures on 3 distinct cards (`codeFailureCards`) within 60 minutes (`windowMinutes`);
  - the same failing test on 2 cards (`sameFailureCards`) within the window;
  - main red: it opens half-open at once, and the red main's critical fix is its one try.
- A red run counts only when the CI classifier calls it a code failure: cancelled or superseded runs (an aggregate
  job red only because others were cancelled), infrastructure failures, flaky runs and failures made only of tests
  known flaky or [in quarantine](flaky-tests-in-quarantine.md) never count. A card's repeated code failures count
  once; its green CI or its merge removes it from the count. Two cards failing the same job and step without naming a
  test are not "the same failure".
- Blocked cards (exhausted review rounds, crashes, `ci_failed`) never open a closed breaker; the burst detector reports
  them.
- Open: no new card of the project starts; running cards go on and may merge. A `breaker.opened` notification (level
  `active`) names the cause.
- After the cool-down (30 minutes) the breaker is half-open: exactly one card starts. Its merge closes the breaker;
  its failure opens it again with double the cool-down, up to 4 hours.
- `POST /api/safety/breakers/<project>/close` closes it by hand.
- An open or half-open breaker is also a signal of the [detector registry](../architecture.md#detector-registry): the
  heart's log names it once when it opens and once when it closes.

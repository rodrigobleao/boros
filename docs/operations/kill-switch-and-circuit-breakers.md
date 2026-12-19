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
  - main red: it opens half-open at once, and the red main's critical fix is its one try. Main is red only while
    its health incident is open: a failure on main's CI infrastructure, which re-runs instead (boros#1449), never
    opens one. Such a breaker closes as soon as main reads green again, without waiting for its try, and the digest's
    `Circuit breaker closed` note says `main of <project> is green again, so the red main that opened it is gone`
    (boros#1451).
- A red run counts only when the CI classifier calls it a code failure: cancelled or superseded runs (an aggregate
  job red only because others were cancelled), infrastructure failures, flaky runs and failures made only of tests
  known flaky or [in quarantine](flaky-tests-in-quarantine.md) never count. A card's repeated code failures count
  once; its green CI or its merge removes it from the count. Two cards failing the same job and step without naming a
  test are not "the same failure".
- Blocked cards (exhausted review rounds, crashes, `ci_failed`) never open a closed breaker; the burst detector reports
  them.
- Open: no new card of the project starts until it is diagnosed; running cards go on and may merge. A
  `breaker.opened` notification (level `active`) names the cause.
- Diagnosis ([ADR 0083](../adr/0083-breaker-diagnosis-and-scoped-hold.md)): at its next tick the heart groups the failures that opened it by signature (the failing test,
  or the jobs and steps when no test is named), reads CI on main's current commit and acts:
  - main fails the same test: main's health incident opens and its critical fix is filed; the fix is the breaker's
    one try, half-open at once;
  - main is green and the same test failed on several cards: a FIX card naming the test is filed (low risk, its write
    scope the test file);
  - CI did not run on main (infrastructure), or is still running or unreadable: it waits
    `safety.breakers.diagnosisRetryMinutes` (10) and reads main again;
  - anything else: the project's head is woken with the grouped failures to decide.
  A second `breaker.opened` notification, titled `<project>: circuit breaker diagnosed`, states the diagnosis and the
  action.
- Once diagnosed, the hold is scoped to the failing area (`safety.breakers.scopedHold`, default on): the failing
  tests' files and the failing cards' write scopes. A Ready card whose write scope cannot touch that area starts; one
  that can is held, and the scheduler inspector's `cardHold` says why. With the setting off, or an area that is not
  known, every new card is held.
- After the cool-down (30 minutes) the breaker is half-open: exactly one card that touches the failing area starts,
  the smallest low-risk Ready card that does (smallest token budget, then fewest write-scope entries, then oldest);
  when no such card is Ready, the first card that starts is the try. Its merge closes the breaker; its failure opens
  it again with double the cool-down, up to 4 hours. A try whose CI stays red on the breaker's failing test (one of
  the tests that opened it) cannot pass until that test is fixed: once it has been red on it for the cool-down, it
  counts as failed the same way, and the breaker's one try is free again after the doubled cool-down (FIX-265). A try
  blocked because its CI failed on infrastructure (`ci_infrastructure`, `ci_cancelled`) says nothing of the change: it
  frees the try instead of opening the breaker again. A red main's try that stops in any way (`no_changes` after a
  re-run already turned main green, say) while main reads green again counts as a success and closes the breaker,
  never reopening it with a doubled cool-down (boros#1451). While
  a card holds the try, `cardHold` names it, and its red failing test with when it counts as failed.
- A try can end without a merge (boros#1428). Done (done 'already satisfied', closed as done) closes the breaker as
  a merge does, and the digest's `Circuit breaker closed` note says what is known: `<card>, its half-open try, merged`
  when the card's merge is in the event log, else `<card>, its half-open try, ended done with no merge of it
  recorded` (a done seen on the board, such as an issue GitHub closed, says nothing of how it ended). Cancelled,
  closed as not planned, sent back to the backlog or deleted from the board frees the try, as a card back in Ready
  does: the next card that starts tries. Every freed try that is done afterwards still closes the breaker, also when
  other cards took the try, and were freed, meanwhile: closing a running card as done cancels its run first, and the
  next card may start before its done is recorded. A freed try back in Ready is an ordinary card again. A consumer of
  the event log settles these (each card status change to done, cancelled or backlog, and each listing of the board);
  the breaker's new state and its digest note commit in one transaction, so a note that fails leaves the breaker as
  it was for the consumer's retry.
- Every tick reconciles each half-open breaker with its try's card, so a missed event (a restart, a card changed on
  GitHub) never leaves one naming a finished card: done closes it, blocked opens it again with double the cool-down
  (or closes a red main's breaker once main is green), any other end frees the try. A try missing from the card cache of a project whose board was never listed yet
  waits; a cached card is settled by its status at once. The tick enforces the kill switch first and reconciles each
  project on its own: a project whose reconcile fails (an unreadable cached card) is reported as a problem and stops
  neither an abort nor another project's reconcile.
- The FIX card the diagnosis filed for a failing test (titled `Breaker: a test fails on several cards: <test>`) is
  never held by the breaker, open or half-open, and does not take the half-open try from another card: it fixes what
  holds the others (FIX-265).
- Closing it by hand: `boros breaker close <project>` from this Mac (`POST /api/cli/breaker/close` with
  `{ "project": "<slug>" }`, the CLI token), the Close action next to an open or half-open breaker's line in the app,
  or `POST /api/safety/breakers/<project>/close`. Each is a `Circuit breaker closed` note in the digest (`closed by
  hand`); an unknown project is a 404.
- An open or half-open breaker is also a signal of the [detector registry](../architecture.md#detector-registry): the
  heart's log names it once when it opens and once when it closes.

**The operator** (HEART-130, [ADR 0103](../adr/0103-operator-loop.md)) stops for both brakes: an incident whose
project's kill switch is engaged (or the global one) or whose breaker is open wakes no operator session, and every action
tool a running operator session calls in that project is refused with the reason (its read-only inspector tools stay
available, as they do to the read-only diagnosis session). `incidents.operator.enabled: false`
stops it everywhere. Its blocked-card diagnosis (boros#1455) is held the same way: while the operator may not run for
a project, its blocked cards are not diagnosed and wait for the hold to lift, or for the ladder's rewrite rung after
its grace; a brake that engages while a card is being diagnosed, or while its retry is prepared, drops the
instruction, and nothing is retried. Its own budget (`feast.operator`, see
[settings](settings.md#the-operators-budget)) only delays it: an incident past the budget waits in a queue and wakes
the operator on a later tick, and is forgotten only when it is resolved first; a blocked card whose diagnosis waits
for the budget is kept from the ladder's rewrite meanwhile. The operator's schedule of analyses (HEART-83) is held the
same way: with the kill switch engaged, a breaker open or the operator off, no scheduled analysis starts in the project
(see [settings](settings.md#the-operators-budget)).

The error budget policy is separate from both (boros#1199): it reads boros's SLOs, not CI or failures, and only
reorders and holds the boros project's cards (fixes first, and features yield to them while an SLO is burned over its long window and still burning over the last
`slo.shortWindowHours`, boros#1375: with no startable fix, perf or chore card, at most `slo.burnFeatureSlots` features run
at once, boros#1399; see [settings](settings.md)). The scheduler inspector's `cardHold` names it after the kill switch, the breaker and a red
main, never for a card holding a budget pass (a named bite's card on its automatic retry, boros#1351).

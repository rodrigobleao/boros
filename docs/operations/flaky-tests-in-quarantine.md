# Flaky tests in quarantine

Every CI run of a card's pull request the heart reads is kept in the state database (`ci_runs`), with the tests the
failed jobs name (from GitHub's annotations, or from the job's log): also a run the card then waits on or runs again
(FIX-139), and when each job started and finished as GitHub reports it (`started_at`, `completed_at`, null when it
did not say; HEART-185), so a job's duration and the median of its successful runs can be read. A test that failed and then passed on the same commit is flaky, on evidence only, and is **quarantined**:

- It stays in quarantine for `quality.flakyQuarantineDays` (default 14; 0 turns quarantine off), kept in the
  `ci_quarantine` table.
- It gets one owner FIX card, `Flaky test: <test>`, filed as a follow-up of the card that saw it and deduplicated
  against the open cards: the owner makes the test deterministic, never by skipping or weakening it. A test whose name
  carries no file (jest, go, cargo) is quarantined without an owner.
- A CI failure whose failed tests are all quarantined runs the failed jobs once more on the same commit. A green re-run
  counts as green; a second failure of only those tests does not block the card (it merges) and is appended to the
  owner card with the count of flaky failures so far.
- A failure that includes any test outside quarantine is handled as before: the fang fixes it, and the card is
  blocked for `ci_failed` after the failed attempts.
- A failure made only of quarantined or known-flaky tests never counts toward the project's
  [circuit breaker](kill-switch-and-circuit-breakers.md) (FIX-248).
- A job known flaky, or whose tests are quarantined, runs once more at most twice per card run (`MAX_FLAKY_RERUNS`):
  past that the fang gets the CI-fix turn with the log, so a real failure is never re-run on every push (FIX-250).
- A job is flaky only when it passed on another attempt of the same workflow run; a pass of a same-named job in
  another run does not count, and a test that failed again on the re-run is a code failure (FIX-250).
- Cancelled jobs, and an aggregate job red only because of them, are neither flaky nor a code failure: their CI runs
  again before anything waits (FIX-250). A re-run that never shows up ends at the checks deadline, on the heart's
  clock, and the heart moves on with what CI shows then.
- When the expiry passes the test leaves quarantine and counts again. Its next flaky failure quarantines it again,
  with the same owner card, which hears that it is back with the counts (flaky failures, times quarantined).
- The digest lists each quarantined test as a note (owner, expiry, flaky failures) until it leaves quarantine.

## Self-hosted runner for a project (optional)

Projects run CI on GitHub-hosted runners (`runs-on: ubuntu-latest`), and that stays the default, as for boros's own
repository ([CI runners](ci-runners.md)). When hosted minutes are not available to a project (billing, spending limit) a
self-hosted runner on the Mac keeps its CI going:

1. In the repository on GitHub: **Settings → Actions → Runners → New self-hosted runner**, choose macOS and follow the
   download and `./config.sh --url https://github.com/<owner>/<repo> --token <token>` steps it shows, in a folder
   outside `~/Dev` (for example `~/Library/Application Support/actions-runner`).
2. Run it as a service so it survives a restart: `./svc.sh install && ./svc.sh start`.
3. Point the workflow's jobs at it in a pull request: `runs-on: [self-hosted, macOS]` instead of `ubuntu-latest`.
   Revert that line to go back to hosted runners.

A self-hosted runner runs the repository's workflow code on the Mac with your user's rights: use it only for private
repositories you own. If it goes offline, jobs wait for a runner and boros reports a `no runner` incident.

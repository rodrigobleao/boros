# CI that did not run

boros tells CI that did not run apart from CI that failed (FIX-97), from GitHub Actions' own records of the jobs: their
steps and the notes GitHub attaches to them (check-run annotations; boros does not read a job's log). A job that ran no
step (GitHub billing or the Actions spending limit, no runner for its `runs-on` label, an outage) is an
**infrastructure** failure. So are these, since boros#1421: a job that failed only in the steps that prepare the runner
around the project's own (GitHub's job setup and teardown, checkout, toolchain setup: cause `setup`, or `network` when
one of its annotations reports a GitHub 5xx, a failed connection or a timeout); a job with such a network annotation
whose failed steps, if any are on record, are each a dependency install or one of those setup steps (cause `network`; a
failed project step such as tests, lint or build keeps the failure the project's, whatever the annotations say); a job
whose annotations say its runner was lost (cause `runner_lost`); and an aggregate job that is red only because of such
jobs. A job that ran until its `timeout-minutes` is never a `setup` or `network` failure: it is the code's (FIX-254).

What boros does next depends on whether the jobs ran. When they never ran (billing, no runner, not started), no card is
blocked for it: the first one opens a CI incident for the project with one `machine.problem` notification naming the
cause and what to do; the card waits with its pull request and frees its agent slot. When they ran and GitHub or the
network failed under them (`network`, `setup`, `runner_lost`), a running card's failure counts towards the project's CI
incident in the same way, but the card does not wait on the incident: boros runs its CI again up to `ci.infraReruns`
times, waiting longer before each, and blocks the card with cause `ci_infrastructure` when CI is still red after them
(boros#1450; see `ci.infraReruns` in [settings](settings.md)). When the same infrastructure failure or the same failing
test hits 2 or more cards within 30 minutes, the incident is **systemic**: merges and retries that only re-run CI
pause, while other cards keep coding up to their pull request. A red default branch is handled as
[a red main](a-red-main.md) above.

Nothing needs a command to recover. Every 5 minutes the heart looks at the default branch and, while an
infrastructure incident is open, asks a waiting pull request's CI to run again. As soon as jobs start, the incident
closes, every waiting pull request runs CI again and cards blocked because CI never ran retry by themselves. A
failing-test incident with no new occurrence for 30 minutes closes by itself. The incident is kept in the state
database (`kv` key `ci.incident.<project>`): it survives a restart.

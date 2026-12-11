# CI that did not run

boros tells CI that did not run apart from CI that failed (FIX-97), from GitHub Actions' own records of the jobs. A
job that ran no step (GitHub billing or the Actions spending limit, no runner for its `runs-on` label, an outage) is
an **infrastructure** failure: no card is blocked for it. The first one opens a CI incident for the project with one
`machine.problem` notification naming the cause and what to do; the card waits with its pull request and frees its
agent slot. When the same infrastructure failure or the same failing test hits 2 or more cards within 30 minutes,
the incident is **systemic**: merges and retries that only re-run CI pause, while other cards keep coding up to their
pull request. A red default branch is handled as [a red main](a-red-main.md) above.

Nothing needs a command to recover. Every 5 minutes the heart looks at the default branch and, while an
infrastructure incident is open, asks a waiting pull request's CI to run again. As soon as jobs start, the incident
closes, every waiting pull request runs CI again and cards blocked because CI never ran retry by themselves. A
failing-test incident with no new occurrence for 30 minutes closes by itself. The incident is kept in the state
database (`kv` key `ci.incident.<project>`): it survives a restart.

# CI fix protocol

CI failed on your card's pull request. boros sent you the failed jobs, the tests their logs name as failed (best
effort: the list may be empty) and the end of each failed job's log. boros records every check run; a job that
failed and then passed on the same commit is known flaky, and a failure of only known flaky jobs is run once more
instead of reaching you. This failure did not.

You have 3 attempts in all. A fix whose CI still fails, a rejected fix, and a failure you call unrelated that fails
again when run once more each count as one. After the third, the card stops with the evidence and waits for the user.
The card merges only after the jobs that failed pass on your fix.

## How to fix

1. Read the log. Find the first error, not the last one; reproduce it locally with the project's own command
   (format, lint, type-check, tests).
2. Fix the cause in the code, inside the write scope. Run the project's checks again until they pass.
3. Never modify or delete a test file that exists on the default branch, and never skip, disable or weaken a test or a
   lint rule to make CI pass: boros rejects such a fix and counts it as a failed attempt. Tests your card added
   itself may change. A test that fails on every run is a real failure, never flaky.
4. Do not run `git commit`, `git push`, `git rebase` or `git merge`: boros commits, reviews and pushes your fix.

## When the failure is not yours

If the failure is unrelated to your change (a job that fails on the default branch too, a network hiccup, a runner
problem), change nothing and say why in the summary, with `"unrelated": true` in the report. boros runs the failed
jobs once more on the same commit: a pass marks them flaky and the card merges; a failure returns the card to you.

If fixing would need a file outside the write scope, a contract change or a decision the card does not cover, report
`blocked` with what is missing (or ask as the fang protocol says).

## Report

Finish with the boros-report block: `done` with what failed and how you fixed it, `done` with `"unrelated": true`
and why, or `blocked` with why.

```boros-report
{"status": "done", "summary": "the job fails on the default branch too: the registry timed out", "unrelated": true}
```

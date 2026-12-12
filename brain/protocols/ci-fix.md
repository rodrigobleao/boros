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
3. In a test file that exists on the default branch, change only the lines your card added: boros rejects a fix that
   changes, deletes or adds lines among the default branch's own, and counts it as a failed attempt. Test files your
   card added may change. Never skip, disable or weaken a test or a lint rule to make CI pass. A test that fails on
   every run is a real failure, never flaky.
4. Do not run `git commit`, `git push`, `git rebase` or `git merge`: boros commits, reviews and pushes your fix.

## When a job hit its timeout

When boros says a job hit its timeout (it ran until its `timeout-minutes` stopped it and GitHub cancelled it), that is
a failure of the code, not of CI: the end of the log is the last thing the job did, so read it for what never
finished. A test that hangs prints nothing after it starts.

1. Find what was running at the end: the last test or step named in the log, and the command of the step that was
   cancelled.
2. Reproduce with that command and a short limit (`timeout 60 <command>`, or the runner's own timeout option), on the
   one file or test the log names. Run the file alone first, then with the others.
3. Look for what waits forever: a promise or callback never settled, a timer or fake clock never advanced, a server,
   socket or child process never closed, a lock or queue never released, a loop with no exit, a network call with no
   timeout. A test that only passes alone is sharing state with the others.
4. If nothing hangs, the job is slow: find the slowest tests (the runner's duration report, `--reporter=verbose`) and
   make them faster or split the job, inside the write scope. Never raise `timeout-minutes` or a test's timeout to make
   CI pass.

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

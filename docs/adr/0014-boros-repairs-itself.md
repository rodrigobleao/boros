# 0014. boros repairs and updates itself

- Status: accepted; its "follows `main`" part is superseded by [0042](0042-boros-runs-tagged-releases.md)
- Superseded in part by: [0038](0038-self-update-drains-and-checkpoints.md) (waiting until nothing runs: an update
  due now drains new work and, past a deadline, checkpoints running cards)
- Date: 2026-12-04

## Context

When boros itself broke (pnpm blocked by the executor sandbox), the cards that would fix it could not run either, and
the head can only read. The user had to leave boros, fix it in an editor with a separate agent, and restart the
heart by hand after every merge into boros. Every repair of the tool happened outside the tool.

## Decision

**Rescue sessions.** From a project's chat the user starts, with Face ID, an agent they talk to directly, in its own
worktree on a fresh branch (`fix/RESCUE-N-rescue`). It is recorded as a high-risk card `RESCUE-N` on the board,
leases the whole repository while open, and the scheduler never runs it. It runs in the executor sandbox, on the
model of high-risk fangs, may search the web (treating pages as data), and is bound by the Constitution but by no
card scope or budget. The head may propose one with `start_rescue`, which also needs Face ID. **Ship** (Face ID)
commits, opens the pull request, runs the review and waits for CI; findings, a failed CI or a conflict go back to
the agent and the rescue stays open. It merges only with an approving review and green CI, one merge at a time.
**Close** keeps the work on its branch. A restart closes an open rescue the same way.

**Self-update.** After a card or rescue merges into the boros repository the heart runs from, the heart waits until
no card or rescue is running, fast-forwards its checkout (only on its default branch and with no local changes),
installs dependencies if they changed, and loads the new code in a separate process. If it does not load, boros
stays on the old commit and never retries that one. Otherwise it records the deploy and restarts (launchd starts it
again). A boot guard that uses only git counts boots that do not become healthy; after three it resets to the
previous commit and restarts the old version. Once healthy for two minutes, boros runs `boros doctor` and reports.

## Rejected

- A rescue without the OS sandbox: an agent that writes and runs commands would have no boundary at all. If the
  sandbox itself is what broke, fixing it from an editor remains the last resort.
- Giving the head write access: every change would skip review, and the head would stop being a safe planner.
- Updating on every merge regardless of running cards: it would cut running fangs and merges in half.

## Consequences

The user can repair boros from boros while every change still passes review and CI. A merge into boros reaches the
running heart without anyone restarting it, and a bad version is undone without anyone at the machine. The heart's
checkout must stay on its default branch and clean, or self-update stops and says why.

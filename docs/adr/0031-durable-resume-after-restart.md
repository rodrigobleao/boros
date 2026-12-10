# 0031. Durable resume after a restart: a card continues where it stopped

- Status: accepted
- Date: 2026-12-09
- Supersedes: [0005](0005-restart-recovery.md); supersedes in part [0038](0038-self-update-drains-and-checkpoints.md) (what the drain waits for)
- Extends: [0051](0051-durable-quota-wake-ups.md)

(Number 0031 is shared with [0031-ai-list-and-routing](0031-ai-list-and-routing.md); the card named this one.)

## Context

ADR 0005 put every card a restart interrupted back in Ready, to run again from the default branch. Later work kept the
branch and resumed some sessions, but the drain of a self-update still waited up to 30 minutes for cards to finish, a
card waiting for the user lost its question, and Claude deletes transcripts after 30 days by default, so a long wait
could find the session gone.

What does a Claude transcript hold after a quota refusal mid-turn? We looked at real boros fang transcripts
(`~/.claude/projects/<cwd>/<session>.jsonl`). Every entry before the refusal is kept, including the `tool_result` of the
last tool call. Then comes one synthetic assistant entry: `model: "<synthetic>"`, `isApiErrorMessage: true`,
`error: "rate_limit"`, no output tokens, and the text `You've hit your 5-hour limit · resets <time> (<zone>)`. After
the resend the same session id goes on, and the next request carries the unanswered tool result. A session refused for
quota mid-turn can therefore be resumed with nothing lost. `pipeline/resume.test.ts` records this shape with
`transcriptTail`.

## Decision

- **Checkpoint.** Right before the heart's process ends on purpose (SIGTERM, SIGINT, or a self-update), no card starts
  another agent turn. Each running card, except one awaiting approval, gets a commit
  `wip(<ID>): checkpoint before <reason>` when its worktree has changes. Its checkpoint is then stored in the key-value
  store under `checkpoint:<project>/<card>`. A checkpoint holds the branch's head sha, the fang's session and runtime
  session id, its worktree, the reason, and the question it waited on. It is cleared when the card's run ends.
- **Self-update.** The drain waits only for agent turns running now, at most 10 minutes
  (`scheduler.updateDrainMinutes`, capped at 10). It then interrupts them, checkpoints every card and restarts. It
  no longer waits for cards to finish. A card between turns (waiting for the user, for quota, for CI) never holds the
  update. A merge, a card in review, a rescue or an adoption is still waited for. From the checkpoint on, no card
  starts another turn. If the restart then fails (for example the service cannot be switched), the cards go on in the
  same process. Their checkpoints are dropped, and a fang whose turn was aborted is told so in its session.
- **Boot.** A card the restart interrupted keeps its status. It is never put back in Ready. Its issue says it is
  resuming. The first tick runs it again in the same worktree, ahead of new cards. Resume happens in order:
  1. Resume the fang's runtime session (`resume`). The session comes from the checkpoint, or after a crash from the
     session the run stored. The first message cites the interruption, says the last command may not have finished,
     and asks the fang to run `git status` first. A card that waited for the user stays in needs_decision, and the
     answer resumes the same session.
  2. If the runtime refuses the resume (transcript gone) or no session was stored, start a fresh session in the same
     worktree. Seed it with the card, `git log --oneline <base>..HEAD`, `git diff --stat <base>...HEAD` and the last
     boros-report. Never start from the default branch while the worktree or the card's remote branch exists.
  3. If that fresh session fails too, block the card with cause `crash` and its branch kept. It goes to the digest
     at once ("every resume path failed after a restart").
- **Transcripts.** boros's Claude sessions run with `cleanupPeriodDays: 3650`, passed as flag settings through the
  SDK's `settings` option. Nothing is written into the project's repository.
- **Janitor.** The janitor never removes the worktree of a card with a stored checkpoint. A card that will not resume
  (done, cancelled or blocked while boros was down, gone, or its project removed) ends its run at boot or at its
  resume, and its checkpoint is cleared then, so its worktree is cleaned up like any other.

## Consequences

A self-update interrupts work for at most about 10 minutes and loses no conversation. A question asked before a restart
is answered in the same session. A card killed by a crash resumes like a checkpointed one, without the checkpoint's
commit: the next run finds the work uncommitted in its worktree. A checkpoint that cannot be committed (a git lock, a
full disk) is still stored, and the error is reported. The SIGTERM checkpoint gets at most 15 seconds, so launchd's
kill never comes first.

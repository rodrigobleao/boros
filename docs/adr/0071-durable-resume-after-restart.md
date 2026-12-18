# 0071. A card interrupted by a restart resumes its own session from a checkpoint

- Status: accepted
- Supersedes: [0005](0005-restart-recovery.md)
- Supersedes in part: [0038](0038-self-update-drains-and-checkpoints.md) (a checkpointed card gets a new fang)
- Date: 2026-12-11

## Context

ADR 0005 put every interrupted card back in Ready and redid its work from the default branch, and ADR 0038 gave a
checkpointed card a new fang: each self-update, reboot or crash threw away hours of a fang's context. Claude Code keeps every session as a transcript
(`~/.claude/projects/<cwd>/<session>.jsonl`) and can resume it by id in the same working directory, so the context
can survive the heart. Whether a resume is safe after the most common interruption, a quota refusal in the middle of a
turn, was measured on this machine's boros fang transcripts on 2026-12-11 (46 sessions with a refusal):

- The refusal is one synthetic assistant entry (`isApiErrorMessage: true`, `error: "rate_limit"`, model
  `<synthetic>`, no output tokens, text `You've hit your … limit · resets …`); only bookkeeping entries follow it.
- The interrupted turn's tool calls and results stay in the transcript before it (45 of 46).
- The session keeps one id: 41 of 46 went on in the same session once the message was sent again; none forked.

`apps/heart/src/pipeline/resume.test.ts` ("a Claude transcript after a quota refusal mid-turn") pins that shape.

## Decision

A card cut short by a restart continues in its worktree, on its branch, never from the default branch and never back
in Ready:

1. **Checkpoint.** On SIGTERM, SIGINT or a self-update past the drain deadline, the heart commits each running card's
   worktree (`wip(<card>): checkpoint before <reason>`) and stores a checkpoint in the kv table: head sha, the heart's
   session id, the runtime session id, the worktree, the reason and the question it waited on. A card waiting for the
   user (`needs_decision`) is checkpointed too and no longer holds an update. A crash leaves no checkpoint; the
   remembered fang session (`resumable.fang`) and its stored runtime session id stand in for it.
2. **Resume cascade** on boot, first that works: (a) resume the same runtime session in the same worktree, its first
   message citing the reason, the branch's HEAD and asking to check `git status` (or, for a waiting card, the answer);
   (b) when the runtime refuses the resume or no session id is known, a fresh session in the same worktree seeded with
   `git log` and `git diff --stat` against the base and the last boros-report; (c) when that fails too, the card is
   blocked with its branch kept and the reason in the digest.
3. A quota refusal needs nothing special: the transcript keeps the turn's work, so resuming or sending the message
   again continues it.

Claude sessions are started with `cleanupPeriodDays` of ten years (inline SDK settings, never a file in the
repository), so a transcript is there to resume.

## Consequences

Restarts cost a turn, not a card. The checkpoint commits appear on the card's branch and are squashed at merge. The
cascade depends on the runtime keeping transcripts by working directory: a runtime that cannot resume falls through to
the seeded fresh session. If Claude changes its transcript shape, the pinned test is the place to re-measure.

# 0068. Kill switch and circuit breakers

- Status: accepted
- Date: 2026-12-10

## Context

boros runs cards on its own and merges them without asking (ADR 0026). Two kinds of runaway can happen: the user sees
something going wrong (a bad deploy, a leaked token, a wrong plan) and needs every agent and every write to stop at
once; or a project fails over and over (red CI, cards whose review rounds run out, crashes) and keeps spending tokens
and CI on more of the same. Before this, the user could only `bask` (running cards go on) or stop the service (which
recovery undoes at the next start), and nothing slowed a project that kept failing.

## Decision

The heart gets two brakes, both in `apps/heart/src/safety/`, both kept in the `kv` table so they survive a restart, and
each engage, release, opening and closing recorded as a note in the project's digest.

- **Kill switch** (the user's brake), global or per project: `boros kill [project]` / `boros revive [project]`,
  `POST /api/safety/kill`, `GET /api/safety`. Engaged, the covered projects' running cards are aborted within one tick:
  their turn is interrupted, their work is committed on their branch, their worktree is kept and they go back to
  Ready. No card of a covered project starts by any path (`launch` refuses it), and head actions there are refused with
  the reason in the head chat. Released, the next tick starts them again on their existing branches.
- **The global kill switch gates every remote write**: push, pull requests, merges, comments, issue creation and
  rewrites, CI reruns and releases are refused with `kill switch engaged` before anything is sent. The gate is
  module-level (`safety/gate.ts`), because git pushes come from `Git` objects built everywhere from a path alone.
  Board status moves are not gated, so stopped cards show as Ready. A stored state that cannot be read counts as
  engaged: the switch fails closed.
- **Circuit breaker** per project (boros's own brake), thresholds in `safety.breakers` of `brain/defaults.yaml`: 3
  consecutive red CI runs, or 2 consecutive cards blocked by exhausted review rounds, or 3 consecutive cards blocked
  for `ci_failed`, `review_exhausted` or `crash` open it (conflict, quota, `ci_cancelled`, infrastructure and
  `out_of_scope` never count; a merge ends every streak). Open, no new card starts while running cards continue and may
  merge; a `breaker.opened` notification (level `active`) names the cause. After the cool-down exactly one card starts
  (half-open): its merge closes the breaker, its failure reopens it with double the cool-down, up to 4 hours.
  `POST /api/safety/breakers/:project/close` closes it by hand.
- **Spent error budgets** (HEART-99's SLOs) switch to gate mode through HEART-25's policy merge gate, with verdict
  `judge`, never `user`: a spent budget makes the policy gate send the merges it covers to the judge. It does not add
  risks to `quality.approvalRisks` or merge through a `next` branch, since either would make the user the bottleneck
  (principle: the user is never the bottleneck).

## Consequences

- A user can stop everything from the CLI or the app in one command, and nothing leaves the machine while the global
  switch is on. Killed cards lose no work and need no retry.
- A failing project stops burning tokens and CI by itself and tries again on its own; the digest shows why.
- The gate is process-wide: every new remote write path must go through `CardsBackend`, `Git.run`/`tryRun` or the
  release host (wrapped by `gatedReleaseHost` in the heart), or call `assertRemoteWrite` itself. A release already
  waiting for its CI is stopped at its merge, tag or GitHub release.
- The safety module and its thresholds are protected paths for boros's own cards.

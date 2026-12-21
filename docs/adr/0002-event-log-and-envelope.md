# 0002. The event log is the source of truth, and every record carries who and where

Status: accepted, phase 0.

## Context

Version 0.4 kept the truth about the work in several places: GitHub issues with a YAML block, 58 database
tables and in-memory timers. The sidebar and the board showed different stories. A request to the planner
was lost when the process restarted, because it was executed before it was recorded.

Version 0.5 must also serve several people and organizations. Adding that to records that never carried
an owner would mean migrating everything.

## Decision

- The log of events is the only source of truth about the work. Boards, reports and metrics are
  projections, rebuilt from the log.
- A command is recorded before it is processed. A request for something outside the kernel is an effect,
  stored in the same transaction as the events and carried out by a dispatcher.
- Every command and every event carries an envelope with the organization, the project, the actor, an id
  and an instant. An event copies the organization, project and actor of the command that caused it.
- One user alone is an organization with one member. There is one code path.

## Consequences

- After a crash, replaying the events rebuilds the state, and pending effects are sent again. Effects must
  be idempotent.
- The audit trail exists from the first commit: who did what, where and when.
- A failure in production is a sequence of events, which is already the test that reproduces it.
- Changing the shape of an event is hard to reverse. Event schemas are reviewed with the highest care.

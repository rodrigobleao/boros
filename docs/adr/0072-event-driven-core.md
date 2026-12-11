# 0072. Event-driven core

- Status: accepted
- Date: 2026-12-11

## Context

What the heart does is spread over current-state tables, issue comments and the in-process hub, whose messages are
lost when nobody listens or the heart restarts. The v0.4 work (ADR 0066: timeline, incidents, SLOs, watchdog) needs
one record of what happened, which each of them can read at its own pace.

## Decision

The heart keeps an append-only event log in `state.db`, and features that react to what happened are named consumers
of it.

- **Closed vocabulary.** Kinds, actors and the data of each kind are declared in `packages/shared/src/events.ts`.
  Append validates against it and refuses unknown fields. Data holds ids, statuses and versions: no free text from
  the user, personal data or tokens.
- **One writer** (`EventLog.append`). It is synchronous, so inside `Db.tx` an event commits with the change it
  records. `seq` only grows and is never reused.
- **Retention.** Triggers refuse any update and the removal of a card's events: they stay with the card. System
  events (no card) are pruned by the hourly janitor sweep after 90 days (an option of the store).
- **Consumers** read in `seq` order from a cursor in `event_consumers`, outside the writer's call. The cursor moves
  after the handler returns: delivery is at least once, so handlers are idempotent. A handler that throws is retried
  with a doubling wait and reported once per event; the writer and the other consumers go on.
- Events complement the current-state tables, which stay the source of truth: nothing is rebuilt by replaying.

## Consequences

- A new feature adds a consumer instead of another call inside the code it observes.
- A consumer failing on one event stops there until its code is fixed: it never skips by itself.
- A consumer registered for the first time reads every retained event.
- A consumer that stays behind for longer than the retention loses the pruned system events.
- After a rollback (ADR 0061), an event of an unknown kind is passed over with a warning, and is not delivered again.
- Hub messages stay for live UI updates; moving emitters to the log is the work of later cards.

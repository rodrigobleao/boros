# 0050. Durable quota wake-ups

- Status: accepted
- Date: 2026-12-09
- Extends: [0005](0005-restart-recovery.md), [0040](0040-blocked-card-recovery.md)

## Context

A card refused for quota waited on an in-memory `setTimeout` until its window reset, for hours or days. A restart
lost that wait: the card started again at once and was refused again. A machine that slept stretched the timer, and
nothing stopped a card that was resumed and refused over and over.

## Decision

A quota pause is a row in `quota_wakeups` (one per card): its runtime and window, an absolute UTC `wake_at`, whether
it is parked, its backoff `attempts` and its `loops`, and `consumed_at`. The tick resumes the rows that are due. No
timer in a pause is longer than one tick interval, and every check compares `wake_at` with the injected clock.

- **Resume.** Taking a due wake-up is a compare-and-set on `consumed_at IS NULL`, so of two hearts or ticks only one
  resumes the card. A card still waiting in the runner resends its message. A card outside the runner (parked, or a
  restart came in between) is added to the restart resume list and starts on that tick, ahead of new cards.
- **Hold.** Until `wake_at`, the scheduler skips a card with a pending wake-up. After a restart, recovery puts the
  card back in Ready as before, and the status file says it waits for the quota reset.
- **Wake early.** A provider reading that shows the window reset, or `boros resume`, sets `wake_at` to now for the
  matching rows.
- **Park.** A reset more than 24 h away parks the card. Its work is kept in its worktree, its session ends, and it
  goes back to Ready. The run ends `held` (lease released, worktree kept). The card is held until `wake_at`.
- **Backoff and loops.** A resumed turn refused at once (no tokens, under 5 s) is rescheduled with exponential
  backoff (1 min doubling, 30 min cap) plus 0-60 s of jitter, and does not count as a loop. A resumed turn refused
  within a minute of its resume counts. The third such resume in a row blocks the card with cause `quota_loop`, which
  has no automatic retry. A turn that is accepted deletes the row, and so does a run that ends without being held.
- **Late tick.** A tick more than twice its interval after the previous one first releases leases that no running
  work holds (adoptions, lessons and rescues hold their own). Then it resumes due wake-ups, and only then dispatches.

## Rejected alternatives

- **Keep timers and re-create them at boot from the stored time.** Timers still drift while the machine sleeps, and
  tests would have to wait on them. Polling from the tick reuses the clock the card recovery store already uses
  (ADR 0040).
- **Store the pause in `card_recovery`.** That table describes blocked cards and their retries. A paused card is not
  blocked, and sharing the table would confuse the digest and the retry counts.
- **A key-value entry per card.** A key-value entry cannot do a compare-and-set on consumption, or a query for due
  rows.

## How HEART-22 extends it

HEART-22 (durable resume after a restart) adds what a resumed card needs to continue where it stopped, such as the
fang session and the last message, as new nullable columns on `quota_wakeups` in a migration of its own. It reads
them when a consumed wake-up starts the card again. The key `(project, card_id)`, the compare-and-set on
`consumed_at` and the rule that the tick alone dispatches stay as they are.

## Consequences

A quota pause survives restarts and sleep, and two hearts on the same state never resume the same card twice. A card
that waits for days frees its slot and lease. Research and interview quota pauses still wait in memory, as before.

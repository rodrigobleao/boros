# 0101. Scheduler holds declare their remedy, and a hold nothing is fixing degrades to one slot

- Status: accepted
- Date: 2026-12-18
- Supersedes in part: the holds of [ADR 0083](0083-breaker-diagnosis-and-scoped-hold.md) (an open or half-open
  circuit breaker) and the red-main hold (FIX-110) only when nothing is fixing their cause: then they degrade to one
  slot, as decided below. While their remedy is in flight they hold as before. [ADR 0099](0099-features-yield-to-fixes.md)
  (features yield to fixes) stays in force; its reasons now name its remedy.

## Context

boros sat idle for hours with free slots, quota and Ready cards because a hold (a circuit breaker, a red main, a
shared file, the error budget) held every card while nothing was fixing its cause: the half-open try was blocked, the
red main's fix was done or blocked, a lease belonged to a card whose run had ended. Nothing said what would end the
hold, nothing noticed the idling, and an eat whose cards were held only until a known time ended instead of waiting
(boros#1424).

## Decision

**Every hold declares its remedy**: the card or event that ends it, when (an ISO time, or `unknown`), and whether it
is in flight now (`scheduler/waits.ts`, one function per kind):

| Hold | Remedy | In flight while |
| --- | --- | --- |
| error budget | fix cards merging and the burn recovering | a fix card of the project runs or can start |
| circuit breaker, open | the half-open try at `halfOpenAt` | the breaker has a `halfOpenAt` |
| circuit breaker, half-open | the try's card passing CI | the try runs or can start (none chosen yet: the first start) |
| main red | its critical fix merging | the fix is being filed, runs or can start |
| shared file | the holding cards ending | each holder runs or can start |
| spec | the spec folder reaching the default branch | its presence is being checked, or an open card writes it |

Each tick the scheduler reports every hold over an eating project's Ready cards with its remedy
(`<reason>; ends with <remedy>, at <time>`, kv `scheduler-holds:<project>`), and `inspect_scheduler` lists them with
the cards each holds. `Heart.cardHold` keeps its reasons as they were (ADR 0099's budget reasons included).

**A hold whose remedy is not in flight degrades to one slot.** After the tick's normal starts, in each eating project
with no degraded start still running, the first Ready card (in the scheduler's order) whose every hold is degraded
starts, passing the breaker but never the kill switch; its reported reason says `nothing is fixing it now, so
it degrades to one slot`. A hold whose remedy is in flight holds as before. Two holds never degrade: the kill switch
(the user's brake declares no remedy) and a spec hold, since a phase card started before its spec is on the default
branch cannot do its work (ADR 0036); the spec hold still declares its remedy. The error budget already keeps
`slo.burnFeatureSlots` features running (ADR 0099), so its degraded form only changes its reason.

**Idle with Ready work is reported.** The `idle-with-work` detector sees, each tick, the eating projects with free
slots, quota and Ready cards. After `scheduler.idleAlertMinutes` (default 15) with no card started, it notes it once to
the project's head and adds one digest item naming each hold and how long it held; a new stretch begins when a card
starts. Idle minutes accrue by hold cause per day, in the digest and `inspect_scheduler`.

**An eat waits on known expiries.** An eat whose Ready cards are all held only by holds with a known expiry (a quota
wake-up, an open breaker's `halfOpenAt`) does not finish: it stays on, and the tick after the expiry starts them.

## Consequences

- boros no longer idles on a hold whose fix is gone; one card at a time probes whether the cause is still there.
- A degraded start can fail for the very cause of the hold (a red main): the cost is one card at a time, bounded.
- New hold kinds must declare a remedy and say whether they degrade (`degrades` in `scheduler/waits.ts`).
- The detector acts through the heart and raises no signal: its alert is its own, never an incident's.

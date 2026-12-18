# 0095. Blocked-card triage splits too-wide cards and never takes an irreversible step

- Status: accepted
- Date: 2026-12-18
- Amends: [0093](0093-blocked-card-triage.md) (two actions before its retry, escalate and defer)

## Context

ADR 0093 gave blocked-card triage a bounded retry and one escalation, and left two cases to later cards. A card that
stops because it is too wide for one run (an `attempt_cap` stop, or a fang asking for smaller cards) gains nothing
from a retry: the next run hits the same width. And a stop that needs an irreversible step (deleting data,
credentials, publishing) must never be acted on by boros: only the user takes the last step of a one-way door.

## Decision

Triage (`heart/blocked-triage.ts`) checks each blocked occurrence in this order:

1. **Irreversible step** (`irreversibleStep`, read from the stop reason): triage never acts. It drops the stop's
   pending automatic retry (ADR 0040) and escalates once, with options to take the step by hand, narrow the card or
   cancel it, even when the card was escalated before for reaching its bound (that told the user nothing of the
   step). A later stop that needs such a step, once the user was told of it for that cause, is **held**: its pending
   automatic retry is dropped and nothing else is done, so the ladder (ADR 0069) stays the only fallback.
2. **Scope too wide** (`scopeTooWide`: an `attempt_cap` stop, or a reason naming the scope cap or asking for smaller
   cards): triage **splits** the card with the replan routine (HEART-114), in place of any retry. The card becomes
   its first piece (`update_card`), the others are created (`create_cards`), chained by `dependsOn`; the first piece
   keeps the card's id, branch and pull request and goes back to Ready with the split's brief. Once per card: a
   piece of a split that stops as too wide again, or a split that cannot be made, escalates instead.
3. Otherwise ADR 0093 stands: defer to an automatic retry or the rescue round, retry within 2 per cause and 4 per card
   with a backoff, then escalate once with the cause, the attempts and the options, and take no further automatic
   retry for that cause.

A split is audited in the digest like a retry or an escalation; its row's step lets a restart finish a split already
saved without replanning again.

## Consequences

- A card too large for one attempt is split within minutes instead of waiting for the ladder's split rung.
- The irreversible guard reads the stop reason with patterns: a reason that names such a step in other words is not
  caught, and the ladder and the fang's own `irreversible` needs_decision remain the other guards.
- A fang's retry planned by ADR 0040 is dropped when triage splits or escalates the card for these reasons.

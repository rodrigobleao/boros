# 0023. Creating Ready cards waits for the user's tap

- Status: superseded by [0026](0026-audit-instead-of-approval.md)
- Date: 2026-12-05

## Context

`create_cards` ran as soon as the head sent it. The user's approval of the interview summary existed only as chat
text that the head interpreted: a head that misread an answer, or did not wait for one, created Ready cards the
scheduler could start at once. Changing a card needs a tap (ADR 0012), and so does promoting one (ADR 0020), while
creating the same Ready card needed nothing.

## Decision

A `create_cards` with at least one card that is not a backlog card waits in the pending actions for the user's tap.
**The tap is the approval of the interview summary.**

- The pending summary names every card: id, title, risk, token budget, write scope, dependencies and acceptance
  criteria; a backlog card of the same batch shows its lane and description.
- The whole batch waits, backlog cards included, and it is validated when the user confirms (unused ids, live
  dependencies, allowed project), against the board as it is then. The head is told the result.
- A rejected batch creates nothing and consumes no id; the head is told.
- A batch of backlog cards only still runs at once: it is a reminder the scheduler never starts, and recording an
  idea must stay cheap.

This extends the card actions of ADR 0012 and changes nothing about which of them need Face ID / Touch ID.

## Rejected

- A tap for backlog batches too: friction with nothing to protect.
- Splitting a mixed batch: cards may depend on each other, and the user approves one plan.
- Validating when the head sends it as well: the board can change before the tap, so that check decides.

## Consequences

Nothing the scheduler can start is created without the user seeing it. A wrong id or dependency reaches the user
before the head hears of it. Like other pending actions, a waiting batch does not survive a heart restart: the head
has to send it again.

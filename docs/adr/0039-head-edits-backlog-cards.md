# 0039. The head edits backlog cards in place

- Status: accepted
- Date: 2026-12-08
- Supersedes: in part [0020](0020-backlog-cards.md) ("a backlog card changes only by promotion or cancellation")

## Context

A backlog card could only be promoted or cancelled, so a head could not move work into one. A message that updated a
backlog card and cancelled the card it took over lost the second card: the update was refused and the cancellation
ran anyway.

## Decision

- `update_card` changes a backlog card's `title`, `description`, `acceptance`, `dependsOn`, `lane` and
  `priorityCritical`; the card stays in the backlog. Write scope, budget, risk and contracts are still decided by
  `promote_card`.
- When an action of a head's message fails or is rejected, the actions of that message that depend on it are not run,
  and the head's chat says why. An action depends on a failed one when it names a card that one was to create or
  change, or when it cancels a card that one names.
- Cancellations run after the message's other card actions, and commands (`run_command`) after them, whatever order
  they were written in.

## Consequences

Backlog cards can be merged and refined without an interview, and each edit is audited and undoable like any other
(ADR 0026), except across a promotion: that is undone first. Dependencies between actions are read from card ids, so
a head that hands work over names the new owner in the cancellation's reason. Actions already run are never rolled
back.

# 0026. Audit instead of approval

- Status: accepted
- Date: 2026-12-06
- Supersedes: [0023](0023-create-cards-waits-for-a-tap.md) and the tap on card actions of ADR 0012

## Context

Card actions of a head waited for the user's tap (ADR 0012), and so did a `create_cards` with Ready cards
(ADR 0023). Fangs' questions no longer wait (ADR 0025), so these taps were the main thing that still blocked work:
a plan sent at night waited until morning. Taps on actions the user would accept anyway train them to tap without
reading. Every one of these actions can be walked back.

## Decision

**Card actions are audited, never approved in advance.** `create_cards` (Ready or backlog), `promote_card`,
`update_card`, `cancel_card`, `retry_card` and `reply_fang` run at once and go in a persisted **undo log** with the
card as it was before. Each project's **digest** lists them for the user to audit.

- Undo: a create or promote whose card has not started is undone exactly (the card is cancelled, or goes back to its
  backlog lane with its previous issue body); a card that started is cancelled and its work stays on its branch. An
  undone update restores the previous fields and issue body; an undone cancel retries the card; an undone retry
  cancels it. A reply to a fang is listed without undo.
- Still gated: `release`, `create_project`, `start_rescue` and high-risk merges need Face ID / Touch ID; an adoption
  (`adopt_items`) and a scope widening the judge leaves to the user need a tap.
- The digest, per project, lists provisional decisions to audit, actions to undo, failures, parked cards and why
  eligible cards did not run, then merged cards in one line, then quota. It is sent once a day at `digestAt` (by
  default when the sleep period ends), and not at all on a day with no new items; it replaces the "While you slept"
  summary. The user accepts, swaps, undoes or acknowledges items one by one or in a batch, in the PWA or with
  `boros digest <project>`. Opens and swaps are recorded per day as an open rate and a veto rate.
- Notifications have levels instead of priorities: `passive` never pushes, `active` pushes in work and awake time,
  `time_sensitive` in every period. Only a red main without a possible revert, a waiting one-way-door step,
  `heart.problem` and `card.high_risk_approval` are time sensitive by default. Old settings migrate low → passive,
  medium → active, high → time_sensitive.

## Rejected

- Keeping the tap for Ready cards only: the plan would still wait for the user, which is what this removes.
- Auto-approving after a timeout: still blocks, and the user still approves without reading.

## Consequences

Plans start without the user; a wrong action costs an undo, and work a started card did stays on its branch. The veto
rate tells whether heads are trusted too much: a rising one is a signal to revisit this decision. The undo log and the
digest live in the heart's database and survive restarts.

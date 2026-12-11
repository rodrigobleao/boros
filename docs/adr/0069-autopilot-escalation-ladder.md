# 0069. Autopilot: blocked cards climb an escalation ladder

- Status: accepted
- Date: 2026-12-10
- Amends: [0040](0040-blocked-card-recovery.md) (what follows a cause past its cap or without a remedy) and
  [0053](0053-rescue-review-round.md) (what follows a `review_exhausted` after the rescue round)

## Context

A cause past its automatic retries, or one with none (ADR 0040), sent the card to the digest, where it waited until
the user noticed it: a `no_changes` or an exhausted review after the rescue round, a push the remote rejected, files
outside the scope from boros's own wip commit, a fang that reported blocked twice (FIX-86). Principle "recover by
itself" (ADR 0028) asks that no card wait for the user to notice it.

## Decision

**The ladder.** On every online tick, in the background, each blocked card with no automatic retry pending (and not
waiting for its one rescue round, ADR 0053) climbs one rung of a ladder per *situation*: its recorded cause,
`push_rejected` when the stop reason shows a rejected push, or `unrecorded` for a card blocked before causes were
stored.

Each climb has three steps. A read-only **rescue** session (role `rescue`) proposes a remedy among the rungs at or
above the card's next one, or asking the user. The **judge** approves it, denies it (the next rung applies) or leaves
it to the user. The heart then applies it, unless the card changed meanwhile. A rescue that proposes nothing, or fails,
leaves the next rung as the proposal. The stop reason and the rescue's words are quoted to the judge as evidence,
outside its irreducible-action net, so a "force push" in a log does not become a question for the user.

The rungs:

1. **Rewrite**: the card is retried on its branch with a brief rewritten from the stop reason, a remedy for its
   situation, and the acceptance criteria to check against the branch.
2. **Split**: the replan routine (HEART-114) splits it; the first piece starts over on a new branch, the next ones
   wait on `dependsOn`.
3. **Cancel**: with the reason recorded on the issue and in `autopilot_ladder`; also at once when no split holds.

- A card climbs 2 hours after its stop at the earliest (after the last retry's backoff, and time for a user who saw
  the stop to act), and never twice for the same situation within 24 hours.
- A situation whose remedy needs a person (`budget_exhausted`: a retry spends a fresh budget, ADR 0040) asks exactly
  one `card.needs_decision` question, and climbs no further. So does a remedy the rescue or the judge leaves to the
  user. Nothing else the ladder does notifies the user: it notes each rung for the project's head.
- Cards already blocked when the migration runs are recorded as seen long ago, so they climb on the first tick after
  the update.

## Consequences

- A blocked card ends merged, split or cancelled with a recorded reason without a user action; the digest holds it
  only during its grace or its 24-hour wait.
- A cancel is reversible: the branch keeps the work, and the user's retry takes the card up again.
- Ready cards running without an eat need self-consumption (HEART-15); until then, a card the ladder makes Ready runs
  at the next eat or bite.
- Code: `apps/heart/src/autopilot/`, called from `Heart.tick`; state in `autopilot_ladder` and `autopilot_seen`.

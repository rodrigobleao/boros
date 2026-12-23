# 0006. Autonomy without consultation

Status: accepted, phase 0. Record 0024 says how its ladder was built, and what of it was not.

## Context

Version 0.4 called its owner 492 times: 374 blocked cards, 45 decisions, 41 approvals of high-risk work
and 32 questions. The owner wants none of that. boros must decide, find its bugs and improve itself
without asking.

The rescue of 0.4, in which a stronger model takes over, finished 55 of 56 cards. It entered late, after
4.3 reviews on average, and review by opinion went on after it.

## Decision

boros does not ask. It decides, records the reason and keeps the decision cheap to undo. It consults, in
order: policy, earlier decisions of the owner on a similar case, the principles of the project, and the
option that is cheapest to undo. Every assumption is written down and appears in the daily summary.

An irreversible step runs only when policy authorizes its class, with a copy, a rehearsal and an automatic
rollback. Otherwise it is prepared, recorded as pending and not executed.

Stuck work climbs a ladder, and each rung changes one thing:

1. Fix in the same session, at most twice.
2. Diagnose: the strongest model, a clean context, no code.
3. Rescue: the strongest model starts again from the last passing commit, with the diagnosis.
4. Compete: two or three independent attempts by different model families. Gates choose.
5. Replan: smaller steps, or a corrected spec.
6. Deliver what is proven and park the rest.
7. Revisit by itself when something changes.

boros may tighten its own limits. It never loosens them: that becomes a suggestion in the summary. A
stream that changes a behavior cannot change, in the same stream, what evaluates that behavior.

## Consequences

- The owner controls boros before, through policy, and after, through the summary. Never during.
- boros will sometimes assume wrong. The design makes the error cheap to undo, not impossible.
- Work that no rung solves stays parked. It is never delivered half done or with a known defect.
- The ladder works within the budget of the stream, and each rung has its success rate measured. A rung that does not solve is
  removed.

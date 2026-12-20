# 0104. Ouroboros loops: nightly grooming, audited afterwards, gated and capped

- Status: accepted
- Date: 2026-12-19
- Supersedes in part: [0087](0087-boros-own-agents.md) (the Actions cell of its HEART-33 Nightly grooming row; see
  "What it may do")
- Builds on: [0026](0026-audit-instead-of-approval.md) (audit instead of approval),
  [0066](0066-delivery-waves.md) and [0073](0073-automatic-backlog-promotion.md) (waves),
  [0068](0068-kill-switch-and-circuit-breakers.md) (kill switch and breakers),
  [0087](0087-boros-own-agents.md) (boros's own agents) and [0103](0103-operator-loop.md) (the operator loop)

## Context

boros eats its own tail: it plans, builds and evolves projects, boros included. The backlog it plans from drifts while
it works: duplicates pile up, cards grow too wide for their scope, and the order stops matching the critical path. The
backlog analysis (HEART-83) reviews that on demand, but nobody asks for it every day, and the user must never be the
bottleneck (principles 1 and 2). A loop that edits the backlog on its own also needs brakes: it must stop when the user
stops boros, slow down when a project keeps failing, and never flood the board with new cards.

## Decision

**Nightly grooming** (HEART-33) is one of boros's own loops: once a night per registered project, on the first tick
inside the sleep period, the heart runs one grooming session as an operator runbook (ADR 0087, ADR 0103). Its
instructions are the shared backlog-review checklist (`brain/protocols/backlog-review.md`, `brain/analyses/backlog.md`,
HEART-83): grooming and the backlog analysis are one review, never two copies. The night is kept in the `kv` table so
a restart does not groom twice, and the session finishes before the project's digest is sent.

- **Audit afterwards, never approval first.** Grooming acts through the normal head card actions; each runs at once,
  goes in the undo log and appears in the next digest with an undo per action (ADR 0026, principle 2). Nothing waits
  for the user.
- **What it may do.** Only `create_cards`, `update_card` and `cancel_card`, and only on Ready and backlog cards. A
  `promote_card`, or any action on a running, in-review or done card, is refused with the reason recorded in the
  session's chat and the audit log. Duplicates are cancelled with reason `duplicate of <ID>`; a card too large is
  narrowed in place, and any split goes through the HEART-114 replan, never a second splitter.
  This replaces the action list of ADR 0087's HEART-33 row (`update_card`, `set_priority`, `cancel_card`):
  `create_cards` is added, because the remainder of a narrowed card and a missing card are new cards (held by the
  daily cap), and `set_priority` is dropped, because the order is the heart's critical path (shown ranked in the
  digest) and a nightly reshuffle of priorities would override the user's. The rest of ADR 0087 still holds.
- **Gating.** No grooming session starts for a project the kill switch covers (global or per project) or whose
  circuit breaker is open (ADR 0068); the reason is recorded and the digest says why no grooming ran.
- **Daily card cap.** Grooming creates at most `loops.dailyCardCap` cards per project per day (default 5); further
  `create_cards` are refused with that reason. The cap lives in a new settings section, `loops`, for boros's own loops.
- **Waves.** Promoting the next wave's parked cards stays a rule of the heart, not a judgement of the session: the
  runbook applies the wave rule (ADR 0066, ADR 0073) and records each promotion in the undo log like any audited
  action; the session's own `promote_card` stays refused.
- **Digest.** The next digest has a Grooming section listing each action, refused ones with their reason, and next-wave
  promotions, each with its undo, and a ranked critical path of the project's Ready cards.

The setting and this record land first (boros#164); the guard, the runbook, the wave promotion and the digest section
are sibling cards (boros#1187, boros#1188, boros#1189, boros#1190).

## Consequences

- The backlog is tidied every night with no one asking, and every change can be undone from the digest.
- A misjudged grooming run costs at most a day's cap of new cards and edits to cards that have not started.
- Grooming spends tokens every night: it follows the operator's budget (ADR 0103) and stops with the kill switch and
  breakers like every other agent.
- Watch the digest's veto rate on grooming actions: a high one means the checklist, not the loop, needs changing.

# 0029. A low disk is time sensitive

- Status: accepted
- Date: 2026-12-06
- Amends: [0026](0026-audit-instead-of-approval.md) (its list of time-sensitive defaults)

## Context

ADR 0026 makes only a red main without a possible revert, a waiting one-way-door step, `heart.problem` and
`card.high_risk_approval` time sensitive by default. On 2026-12-06 the disk filled: temporary folders of agents and
tests took nearly 7 GB and cards failed with ENOSPC (HEART-40, HEART-42). A full disk stops every card and does not
fix itself, so it cannot wait for the next active period.
Environment errors are notified as `machine.problem`, which is `active`: making it time sensitive would also push a
dropped connection or a DNS failure during sleep, which fixes itself.

## Decision

Free disk under `scheduler.minFreeDiskGb` is its own event, `disk.low`, time sensitive by default, sent at most once
an hour. Every other environment error stays `machine.problem`, `active`. The list of ADR 0026 becomes those four
events plus `disk.low`.

## Consequences

- A filling disk wakes the user at any hour; flaky networks still do not.
- While the disk is low no new card starts and the janitor sweeps at once (principle 9), so the push usually comes
  with boros already cleaning up; the user acts only when the janitor cannot free enough.
- `settings.test.ts` pins the time-sensitive defaults: a future change to them needs an ADR like this one.

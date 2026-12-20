# 0114. A resumed feature counts against the burn limit once it runs

- Status: accepted
- Date: 2026-12-20
- Supersedes, for features a restart resumes, the "does not count against the limit" clause of
  [ADR 0099](0099-features-yield-to-fixes.md), which stays in force otherwise.

## Context

ADR 0099 says a feature a named bite or a restart asked for starts as before and does not count against
`slo.burnFeatureSlots`. A named bite always grants its card a budget pass (boros#1351), so that card never counts.
A restart grants no pass. It exempts the resumed feature only for the pick that resumes it (`requestedCard` in
`resumeRecovered`), and every later plan counts it like any running feature that holds no pass (boros#1690). A
feature without a pass already counted against the limit before the restart. If it stopped counting after the
restart, each resumed feature would leave room for one more feature to start, beyond the limit.

## Decision

A feature a restart resumes is never held by the burn limit while it resumes: the pick that resumes it ignores the
yield and the limit. Once it runs, it counts against `slo.burnFeatureSlots` like any running feature, unless it holds
a budget pass. A pass survives a restart (it is stored in the heart's database), so a resumed feature holding one
still counts against no limit. A feature a named bite started keeps its budget pass, as ADR 0099 says.
The planner (`planBatch` in `scheduler/select.ts`) is unchanged.

## Consequences

- Once a resumed feature without a pass runs, later ordinary picks count its lease: it never makes room for another
  gated feature.
- The resume exemption still lets the limit be exceeded for a while. A restart releases the interrupted cards'
  leases, and a resume that cannot start yet (a file conflict, a reservation) waits for a later tick. Meanwhile an
  ordinary pick may start another gated feature in the free room. When the resume can start, it ignores the limit,
  and both run until one ends.
- If more gated features were running than `slo.burnFeatureSlots` allows when the heart stopped, they all resume and
  all count. No other gated feature starts until enough of them end. Features that hold a budget pass (resumed or
  started by a named bite) are not gated: they still start beside a full limit and take no feature slot.

# 0114. A resumed feature counts against the burn limit once it runs

- Status: accepted
- Date: 2026-12-20
- Supersedes, for features a restart resumes, the "does not count against the limit" clause of
  [ADR 0099](0099-features-yield-to-fixes.md), which stays in force otherwise.

## Context

ADR 0099 says a feature a named bite or a restart asked for starts as before and does not count against
`slo.burnFeatureSlots`. A named bite always grants its card a budget pass (boros#1351), so that card never counts.
A restart grants no pass. It exempts the resumed feature only for the pick that resumes it (`requestedCard` in
`resumeRecovered`), and every later plan counts it like any running feature (boros#1690). Before the restart that
feature already counted against the limit. If it stopped counting after the restart, a restart would make room for
one more feature, and the limit would depend on how often the heart restarts.

## Decision

A feature a restart resumes is never held by the burn limit while it resumes: the pick that resumes it ignores the
yield and the limit. Once it runs, it counts against `slo.burnFeatureSlots` like any running feature, unless it holds
a budget pass. A feature a named bite started keeps its budget pass and counts against no limit, as ADR 0099 says.
The planner (`planBatch` in `scheduler/select.ts`) is unchanged.

## Consequences

- A restart never raises the number of features running while the budget burns.
- A resumed feature can fill the limit, so a Ready feature waits until a running one ends, as before the restart.
- If more than `slo.burnFeatureSlots` features were running when the heart stopped, they all resume and the extra ones
  count. No new feature starts until enough of them end.

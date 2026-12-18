# 0097. Multi-window error budget burn

- Status: accepted
- Date: 2026-12-18

## Context

The error budget policy (boros#1199) held the boros project's feature cards while any SLO was burned over its 7-day
window. A burst of bad outcomes kept features waiting for up to a week after it ended, even once the SLO was back under
target: the hold measured the past, not whether the budget was still burning (boros#1375).

## Decision

Each SLO is also measured over a short window, `slo.shortWindowHours` (default 24), over the same outcomes. An SLO holds
the policy only while it is burned over its long window **and** burning over its short one; a burned SLO under target
over the short window is *recovering* and holds nothing. A short window with fewer than `slo.shortWindowMinOutcomes`
(default 10) outcomes is not judged against the target: any bad outcome in it burns, none does not, so a quiet day never
hides a real failure. A still-open late wait counts in the short window from when it became late.

No target changes and no outcome is dropped: the long window's measurement, `burned` flag and report are as before. The
hold names the windows that hold it and since when (the short window's first bad outcome): `inspect_scheduler`,
`Heart.cardHold` and the digest say the same. A named bite's budget pass (boros#1351) is unchanged.

## Consequences

- Features start again within a day of the SLOs recovering, while fixes still go first while the budget burns now.
- The short window's `since` is its first bad outcome, read from the data, so a heart restart does not reset it; it is a
  lower bound when the burn began before the short window.
- A lower minimum makes the short window more sensitive to a single bad outcome; a higher one makes more days judged by
  "any bad outcome burns".

# 0094. Claude quota reader

- Status: accepted
- Date: 2026-12-18
- Supersedes in part: [0055](0055-quota-signals-without-probes.md) (the Claude adapter's missing reader, and when the
  heart runs readers)

## Context

ADR 0055 gave runtimes an optional read-only quota reader. Claude had none: its usage endpoint was rejected because it
needed the user's login token outside the Agent SDK. Claude's readings therefore came only from running agents' events
and refusals, and the heart read quotas only at boot and while work was paused for quota, so a start or a long card
could plan on a reading hours old.

The Agent SDK now exposes the data behind Claude Code's `/usage` as a control request on a query
(`usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`): the plan's 5-hour and 7-day utilisation and reset
times, read by Claude Code with its own login. It is marked experimental.

## Decision

The Claude adapter implements `readQuota()` with that control request. It needs a live Claude Code process, not a
model turn: the adapter starts a query in streaming-input mode, never sends it a message, asks for the usage (skipping
the transcript scan), then closes it. It loads no project settings and keeps no transcript. `five_hour` is the
`session` window and `seven_day` the `weekly` one; no plan limits (`rate_limits_available` false or `rate_limits`
null) reads as both windows unknown. A missing method or an answer of unknown shape throws, so the reading stays as it
was. Only the Claude adapter names the method (`runtimes/quota-vendor-names.test.ts`).

The heart runs readers at boot; on each tick for the runtimes running cards, and for all of them while work is paused
for quota, when their reading is older than `feast.quotaReadMaxAgeMinutes` (5); and before a card or its review
starts, for every enabled runtime whose reading is unknown or older than that. A read that has not answered within
`feast.quotaReadTimeoutSeconds` (30) is abandoned: the reader gets an abort signal and stops what it started
(the Claude adapter closes its query, and with it the Claude Code process). A failing reader is warned about once per cause until a read
succeeds.

## Consequences

Claude's paused work resumes as soon as its window resets, and Feast plans starts on current readings, with no probe
turn. The experimental method may be renamed or removed in an SDK release: the reader then fails with one warning and
Claude falls back to rate-limit events and refusals, as before. The rest of ADR 0055 (the three sources and their
order, the paused-eat retry) stands.

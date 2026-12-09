# 0049. Quota signals without probes

- Status: accepted
- Date: 2026-12-09
- Extends: [0009](0009-vendor-neutral-quota.md)

## Context

Readings of a runtime's quota came only from running agents, so an eat paused for quota had to start a card just to
learn whether the window had reset (the paused-eat retry). That spends a model turn per check.

## Decision

Quota comes from three sources, in order of trust:

1. **A read-only reader** of the runtime itself: an optional `readQuota()` on the runtime adapter, returning the
   vendor-neutral `session` and `weekly` windows without starting a model turn. The Codex adapter implements it with
   `codex app-server` and `account/rateLimits/read`. The Claude adapter has none.
2. **Rate-limit events** of running agents (the Agent SDK's and Codex's own events).
3. **A refusal**: a turn the provider rejects for quota, which pauses the work.

The heart runs a reader at boot and, while an eat is paused for quota, whenever its stored reading is older than
5 minutes. The result goes through `UsageTracker`, so a later window fires `usage.reset`. A failing reader (binary
missing, timeout, unknown shape) leaves the reading as it was, is logged with the runtime and the cause, and never
stops the tick.

Rejected: Claude's undocumented usage endpoint. It is not a supported interface, needs the user's login token outside
the Agent SDK, and may change or be blocked without notice.

Kept: the paused-eat retry (one card per `quotaRetryMinutes`). It remains the fallback for runtimes without a reader.

## Consequences

Codex paused eats resume as soon as the provider's window resets, with no probe turn. Claude behaves as before. A
new runtime gains the same by implementing `readQuota`; nothing outside an adapter assumes a vendor's limits.

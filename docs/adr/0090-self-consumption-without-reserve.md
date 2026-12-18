# 0090. Self-consumption without reserve

- Status: accepted
- Date: 2026-12-13
- Supersedes: [0033](0033-self-consumption.md)

## Context

[0033](0033-self-consumption.md) replaced Always Feasting with self-consumption, but kept a 20% interactive reserve
of the session window, a `boost` mode that dropped it until midnight, the 20% weekly reserve, and a fail-closed rule:
while the window's usage was unknown, no card started. Usage readings come from running agents, so after a reset or
a long idle time usage is unknown, and fail-closed stopped self-consumption with nothing to restart it (principle 5).
The reserves also left quota unused that the provider enforces anyway: a full window is refused by the provider, and
a refused turn already pauses its card until the reset ([0051](0051-durable-quota-wake-ups.md)).

## Decision

**Self-consumption** is one setting, `selfConsumption`, with `mode: on | off` (default `on`) and `eligibleRisks`
(default `[low, medium, high]`): while on, the heart starts every dispatchable card whose risk is eligible by itself.

- **No reserve:** neither of the session window nor of the weekly window. There is no `boost` mode.
- **No stop threshold:** known, stale or high usage never holds dispatch back; `feast.stopAtUsage` no longer stops
  eating or self-consumption.
- **Unknown usage does not stop dispatch.** Only a provider's quota refusal does: the card that hit it pauses with its
  wake-up, and no other card routed to that runtime starts until the wake-up is due or a reading shows the reset.
- **Eligible risks** are a list in the setting; a card whose risk is not in it starts only through `eat` or `bite`.
- `eat` and `bask` stay per-project overrides, as in 0033. Feast shares still apply, and windows stay vendor-neutral
  ([0009](0009-vendor-neutral-quota.md)).
- An older settings file's `alwaysFeasting.enabled` loads as the mode; the retired keys (`today`, `boost`,
  `boostUntil`, `interactiveReserve`, `weeklyReserve`) load without error and are ignored.

## Consequences

- boros may use the whole window, the user's own interactive use included: when they need room, they switch the mode
  off (Feast screen, Settings, a head's `set_setting`, or `boros` CLI) or bask a project.
- Self-consumption never stalls on a missing reading.
- Always Feasting, Today we are feasting, the reserves and boost are gone from the code, the UI, the brain and the
  documents.

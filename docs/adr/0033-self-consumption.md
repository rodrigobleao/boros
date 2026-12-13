# 0033. Self-consumption replaces Always Feasting

- Status: accepted
- Superseded by: [0090](0090-self-consumption-without-reserve.md)
- Date: 2026-12-07
- Supersedes: Always Feasting and Today we are feasting, decisions 29 and 30 of the specification
  ([0001](0001-specification-v1.md))

## Context

Always Feasting only spends quota that is about to be lost: it waits for a computed start time and for 60 minutes
without activity, and a second toggle lifts the activity rule for a day. Principle 5 says boros starts work by itself.
What the user needs protected is room in the session window for their own use.

## Decision

**Self-consumption** is one setting with the mode `off | on | boost`, default `on`: boros starts ready cards by itself.

- **`off`:** no card starts by itself.
- **`on`:** keeps a **20% interactive reserve** of the session window: no new card starts into it. There is no computed
  start time and no inactivity rule.
- **`boost`:** drops that reserve until local midnight, then the mode is `on` again.
- **Unknown usage fails closed:** while the session window's usage is unknown, no new card starts.
- **Eligible risks** are low and medium; **only low for the boros project** until the eval suite (HEART-30) exists.
- **`eat` and `bask` stay as overrides** per project: `eat` works on it whatever the mode, with eat's own rules;
  `bask` starts nothing there, whatever the mode.

The 20% **weekly** reserve of decision 29 is not changed by this record. Feast shares still apply, and windows stay
vendor-neutral ([0009](0009-vendor-neutral-quota.md)).

## Consequences

- Work no longer waits for the user to be away; the reserve, not their activity, is what protects them.
- boros may use the window while the user does: their use counts against the same 80%.
- Usage readings come from running agents, so after a reset or a long idle time usage is unknown. The implementation
  must get a reading without starting a card, or fail-closed stops Self-consumption for good (principle 5).
- The `alwaysFeasting` settings, the Feast screen, the notifications and the documents that name Always Feasting
  change with the implementation; until then the old behaviour runs.
- Changing the settings schema, defaults and scheduler is high risk and needs the user's approval.

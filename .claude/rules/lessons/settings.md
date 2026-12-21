---
paths:
  - "packages/shared/src/settings.ts"
  - "packages/shared/src/settings/**"
  - "brain/defaults.yaml"
  - "brain/defaults.d/**"
  - "apps/heart/src/settings/**"
---

# Lessons learned: settings

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- zod 4 z.record(z.enum(...), V) requires every key: adding an EventName needs a default level for it in brain/defaults.yaml (HEART-38)
- apps/heart server tests can build a real SettingsStore from brain/defaults.yaml and pass a partial fake Heart to createApp; the routing routes (server/routing.ts) read sessions.cooldowns, sessions.restCause, sessions.modelPerformance and usage, as the fixture in server/routing.test.ts supplies (UI-17)
- Settings fields added to an existing SettingsSchema section, and a new key in SettingsSchema.runtimes, need their own zod .default(...) so a settings file with the older section still parses; for runtimes, settings.test.ts builds its old-shape defaults file with the runtimes of legacy-defaults.yaml, which lack the new key (HEART-125, HEART-55)
- The Settings page renders a list of objects as one text field and saves it back as a string: shape a new settings list of objects as a record keyed by name (FIX-229)
- matrix.test.ts and settings.test.ts compare every default routing cell with the legacy AI list: changing any default chain in brain/defaults.yaml needs both test files in the card's write scope (HEART-171)
- A settings section is packages/shared/src/settings/<section>.ts plus brain/defaults.d/<section>.yaml plus one line in SETTINGS_SECTIONS (packages/shared/src/settings.ts, which zod parses with unknown keys stripped); until brain/defaults.yaml is retired, mirror every default there too (defaults-loader.test.ts fails without a defaults file for every section). A card scoped only to settings.ts and defaults.yaml lacks packages/shared/src/settings/<section>.ts, brain/defaults.d/<section>.yaml and the changelog fragment: ask for those up front with a scope request. A replan that moves settings.ts to another piece leaves the piece that adds the section without the file that registers it: that piece asks for packages/shared/src/settings.ts the same way (HEART-175, boros#372, boros#78, HEART-64)
- Matrix AIs in brain/defaults.yaml name Claude models by alias (opus, sonnet) while the adapter catalogue uses full ids (claude-opus-5-5): map between them through llm_calls request_model to response_model, not by name (boros#587)
- Settings records merge key by key with the defaults (settings/merge.ts deepMerge), so a default record entry can only be removed by setting it to null: make such record values nullable in the schema (boros#1280)
- A new setting in an existing section goes in packages/shared/src/settings/<section>.ts plus brain/defaults.d/<section>.yaml and brain/defaults.yaml, never in settings.ts, and not only as a zod .default (the reviewer rejects that). A card naming only settings.ts asks up front for all three paths (the schema file and both defaults files); a card naming only the schema file asks for the two defaults files (boros#1338, boros#1455)
- Adding a Role to ROLES (packages/shared/src/settings/common.ts) also needs packages/shared/src/settings/ais.ts ROLE_CAPABILITIES, apps/heart/src/settings/matrix.ts NEW_ROLES, apps/heart/src/settings/legacy-defaults.yaml, apps/ui/src/lib/models.ts ACTION_LABELS, apps/ui/src/lib/routing.test.ts and apps/heart/src/usage-metrics/performance.test.ts (a full matrix literal and a role count): ask for all of them up front (boros#793)
- incidents.operator in packages/shared/src/settings/incidents.ts holds only `enabled`: the operator's turns-per-hour and tokens-per-day settings that boros#793's card described were never added; boros#1455 put them in feast.operator (boros#1455)
- A test of a shipped default must assert the raw parsed brain/defaults.yaml and brain/defaults.d/<section>.yaml values, not only SettingsStore.get(): the zod .default would hide an empty section (apps/heart/src/settings/settings.test.ts) (boros#164)
- Settings section names include github, web, cards, state and release (packages/shared/src/settings.ts SETTINGS_SECTIONS): a check that reads '<section>.<word>' as a setting name must exclude site names such as github.com (boros#1705)

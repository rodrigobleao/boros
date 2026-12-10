# 0056. Routing as an explicit role × risk matrix

- Status: accepted
- Date: 2026-12-09
- Supersedes: [0031](0031-ai-list-and-routing.md) for routing (its API-key proxy, ACP runtime and capabilities stay)

## Context

ADR 0031 routes with one ordered AI list: a role goes to the first entry that lists it, whose risk ceiling covers the
card's risk. One order and a ceiling cannot say "Fable reviews high-risk cards, Codex the low-risk ones"; the user has
to reorder the list and tune ceilings until the outcome happens to match, and cannot see why a pick changed.

## Decision

**The AIs are a catalogue; routing is a matrix the user sets exactly.** `settings.ais` keeps each AI's runtime, model,
family, auth kind, capabilities and effort, without roles or ceilings. `settings.routing.matrix` has one row per role:
a `default` chain (also used for work without a card risk), a chain per risk (`low`, `medium`, `high`; null inherits
the row default) and `alternateFamily`.

- **Resolution** (`apps/heart/src/routing/resolve.ts`, the only resolver: sessions, Settings and "Who takes this?" use
  it): take the cell's chain, then the first link on an enabled runtime, with the capabilities the role needs, isolated
  (executor roles, ADR 0003), installed and not resting. When every usable link rests, the first one (the work waits).
- **Every rule that changes a pick is shown**: each skipped link carries its rules (`unknown`, `disabled`,
  `capability`, `isolation`, `not_installed`, `resting`, `family`), in the Settings cell, in "Who takes this?" and in
  the session's log when a session does not start on the chain's first link.
- **Family alternation is an explicit per-row toggle**: a row with it prefers a link of another family than the
  author's (the fang's); no role alternates implicitly. The review row has it on by default.
- **Fallback** still happens only on availability failures, as in ADR 0031.
- **Migration**: an old AI list and the older `roles` matrix convert on load (settings file, defaults, patches) to a
  matrix that resolves every role, risk and resting combination to the same runtime, model and effort.
- **API**: `GET /api/routing`, `POST /api/routing/preview`, `POST /api/routing/explain`, with zod schemas in
  `packages/shared/src/routing.ts`. Saving stays `PUT /api/settings`, which asks for Face ID.

## Rejected alternatives

- **Keep the list and add per-role orders**: two places say who plays a role, and the ceiling stays implicit.
- **A matrix with one AI per cell**: no fallback when it rests; chains keep ADR 0031's availability fallback.

## Consequences

- Adding a model is one catalogue entry plus the cells that should use it; removing one names the cells it leaves.
- The store refuses a chain that names an unknown AI and a role left at any risk without an AI on an enabled runtime;
  whether that AI is installed, isolated or awake is a warning in Settings, confirmed by the user.
- ADR 0045's learned ranking, when built, reorders a cell's usable links instead of the list's eligible entries.

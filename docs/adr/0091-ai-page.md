# 0091. AI has its own page

- Status: accepted
- Date: 2026-12-15
- Relates to: [0056](0056-routing-matrix.md) (the routing matrix it shows; its "Settings > AI" is now the AI page)

## Context

ADR 0056 put the runtimes, the AIs and the routing matrix in a collapsible "AI" section of Settings. It is the part of
Settings the user opens most, and its matrix and "Who takes this?" panel need the page's width; inside a section among a
dozen value lists it was hard to find and cramped.

## Decision

**AI is a top-level page, `/ai`, with its own entry in the navigation** (the sidebar, which is also the mobile drawer).
It shows what the Settings section showed (Tools: runtimes and AIs; Routing: the matrix and "Who takes this?"; the
routing cooldown) and saves the same way: through `PUT /api/settings`, which asks for Face ID. The heart's API and the
settings schema do not change.

- Settings has no AI controls; it keeps one line that links to `/ai`.
- A link or saved state that names `ai`, `runtimes`, `models`, `roles`, `ais`, `ai-list` or `routing` in Settings
  (`/settings#ais`) resolves to `/ai` (`apps/ui/src/lib/ai-links.ts`); an open-sections state saved with `ai` drops it.

## Consequences

- Docs and messages say "the AI page" where they said "Settings > AI".
- The page can grow (per-AI performance, history) without crowding Settings.
- Nothing changes for the heart: the settings paths (`ais`, `runtimes`, `routing`) stay where they are.

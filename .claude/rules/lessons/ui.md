---
paths:
  - "apps/ui/**"
---

# Lessons learned: ui

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- apps/ui tests run without a DOM: put interaction logic in src/lib and test it with fakes, keeping components as thin wiring (UI-5)
- In apps/ui the page scroll container is <main> in Shell.tsx, not the window: scroll-related code must target it (UI-6)
- apps/ui/src/tokens.test.ts rejects any .tsx class name ending in -line, -ink, -ground, -teal, -amber or -gold as an old colour name (e.g. `tool-line`) (UI-7)
- apps/ui/src/components/Chat.tsx keys a Record by every shared Command: adding a value to COMMANDS in packages/shared needs Chat.tsx in the card's write scope (HEART-39)
- Decisions taken in lick all interviews are filed under card `interview` (decisions.list(project, "interview")), not the interviewed card's id (UI-35)
- apps/ui can render components in tests with renderToStaticMarkup, but useOptimisticBoard's useSyncExternalStore has no server snapshot: mock ../lib/board-react (UI-36)
- A test in apps/ui that renders Chat must mock ./MicButton, which reads `window` and fails without a DOM (UI-40)
- Adding a CardStatus breaks typecheck in apps/ui/src/lib/backlog.ts (COLUMN_LABEL) and apps/ui/src/lib/status.ts (STATUS_TEXT/STATUS_DOT): ask for both, with their tests, up front (FIX-60)
- Run the apps/ui tests on their own, not alongside the heart suite: BoardBody.test.tsx has a 300 ms wall-clock budget that fails under load (FIX-90)
- Adding a value to RUNTIMES in packages/shared breaks RUNTIME_TRAITS in apps/heart/src/settings/ai-list.ts and the Settings["runtimes"] literal in apps/ui/src/lib/models.test.ts: put both in the card's write scope (HEART-55)
- SettingsStore.update runs patches through settings/matrix.ts migrateRouting: tests may still pass old `roles` matrices or AI-list `ais` entries with roles/riskCeiling, and they become routing.matrix rows (UI-44)
- apps/ui/src/components/Modal.test.tsx mocks ../lib/hooks with only useLive: a new hook used by CardDetails.tsx must be defined in CardDetails.tsx or the mock extended (UI-13)
- The Settings page (apps/ui/src/routes/settings.tsx) renders every leaf of a section from the schema: to hide a setting from the UI, filter it in leaves() rather than changing the schema (UI-13)
- Adding a value to ROLES in packages/shared needs apps/ui/src/lib/models.ts (ACTION_LABELS) and the RoutingMatrix fixture in apps/ui/src/lib/routing.test.ts in the card's write scope (HEART-112)
- The digest page component is apps/ui/src/components/DigestViews.tsx (DigestBody); there is no Digest.tsx, so a new digest section can be added from routes/pages.tsx DigestPage (HEART-126)
- The board's columns are rendered by apps/ui/src/components/BoardColumns.tsx and cards by CardItem in routes/pages.tsx; there is no Board.tsx or Card.tsx (FIX-205)
- A test for a CardItem in apps/ui/src/routes/pages.tsx must live in a file inside the card's scope (e.g. components/BoardColumns.test.tsx): export CardItem and vi.mock ../lib/board-react and the CardDetails and Chat components before a dynamic import of ../routes/pages (UI-47)

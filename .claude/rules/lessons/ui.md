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
- Adding a value to RUNTIMES in packages/shared breaks RUNTIME_TRAITS in apps/heart/src/settings/ai-list.ts and the Settings["runtimes"] literal in apps/ui/src/lib/models.test.ts: put both in the card's write scope (HEART-55)
- SettingsStore.update runs patches through settings/matrix.ts migrateRouting: tests may still pass old `roles` matrices or AI-list `ais` entries with roles/riskCeiling, and they become routing.matrix rows (UI-44)
- apps/ui/src/components/Modal.test.tsx mocks ../lib/hooks with only useLive: a new hook used by CardDetails.tsx must be defined in CardDetails.tsx or the mock extended (UI-13)
- The Settings page (apps/ui/src/routes/settings.tsx) renders every leaf of a section from the schema: to hide a setting from the UI, filter it in leaves() rather than changing the schema (UI-13)
- Adding a value to ROLES in packages/shared needs apps/ui/src/lib/models.ts (ACTION_LABELS) and the RoutingMatrix fixture in apps/ui/src/lib/routing.test.ts in the card's write scope (HEART-112)
- The digest page component is apps/ui/src/components/DigestViews.tsx (DigestBody); there is no Digest.tsx, so a new digest section can be added from routes/pages.tsx DigestPage (HEART-126)
- The board's columns are rendered by apps/ui/src/components/BoardColumns.tsx and cards by CardItem in routes/pages.tsx; there is no Board.tsx or Card.tsx (FIX-205)
- A test for a CardItem in apps/ui/src/routes/pages.tsx must live in a file inside the card's scope (e.g. components/BoardColumns.test.tsx): export CardItem and vi.mock ../lib/board-react and the CardDetails and Chat components before a dynamic import of ../routes/pages (UI-47)
- apps/ui/src/components/CardHistory.tsx also consumes groupTools/ChatRow from lib/chat-groups.ts: add a new row kind through a separate function, not by widening ChatRow (boros#799)
- In apps/ui/src, never write a card ref like `#1200`, `boros#1200` or `boros#265` in code, comments or strings: tokens.test.ts reads `#` plus 3–8 hex digits as a raw colour and fails; write 'card 1200' (boros#265, boros#1201)
- The Settings page's section list lives in apps/ui/src/lib/settings-sections.ts (SETTINGS_SECTIONS), testable without rendering; renamed sections map old hash ids in currentSection (boros#1205)
- Settings/AI UI tests render with renderToStaticMarkup and vi.mock of @tanstack/react-query and @tanstack/react-router (Link as <a href>); effects do not run there (boros#1255)
- In apps/ui/src/routes/ai.test.tsx, exercise rendered Save handlers against a real QueryClient and inspect the settings PUT payload to catch stale drafts and overlapping catalogue writes. (boros#1256)
- No page in apps/ui renders GET /api/safety: a card adding a breaker or kill-switch control to the UI needs a route file (apps/ui/src/routes/pages.tsx) in its write scope up front (boros#1428)
- apps/ui does not depend on zod: validate stored JSON by hand in apps/ui/src/lib (idea-outbox.ts parseStored) or the test fails with 'Cannot find package zod' (boros#73)
- apps/ui tests render with renderToStaticMarkup, so a new render never updates an earlier render's MutationObserver: a stale-closure bug in useMutation options cannot be reproduced there; pass the target as the mutation variable and key the component instead (boros#1428)
- To test apps/ui handlers that depend on effects without a DOM (apps/ui/src/components/Chat.test.tsx): mock react so useState is kept by slot (apply function updaters), useEffect collects effects to run after each renderToStaticMarkup, and useSyncExternalStore returns snapshot(); then call the props captured by a spied react/jsx-dev-runtime (boros#73)
- In apps/ui a system-role ChatMessage is collapsed into the 'heart lines' row by groupChat (apps/ui/src/lib/chat-groups.ts) and never reaches StoredMessage: anything a system message must show in the chat has to be rendered from HeartLines in apps/ui/src/components/chat/Messages.tsx (boros#1185)
- apps/ui/src/lib/analysis.ts and the review routes: ReviewFindingsRequest is strict and lives in packages/shared, so extra request context (report time, proposal) goes in the query string unless the shared schema is in scope (boros#1185)
- UI state that must survive a reopened chat or a reconnect belongs in a react-query query fetched from a heart route (lib/live.ts invalidates every query when the socket reopens), not in a store filled only by live messages; such a card needs apps/heart/src/server/app.ts and a routes file in its write scope up front (boros#797)
- When consolidating .claude/rules/lessons/heart.md leaves more distinct true lessons than the cap, ask with a scope request to move lessons about other areas (apps/watchdog, apps/ui, runtimes, packages/shared) into their own area files instead of joining or deleting: boros#1665 lost three review rounds to joins before doing so (boros#1665)
- apps/ui/src/lib/live.ts drops a chat.message for a chat whose messages query is not loaded, and react-query reuses an in-flight fetch when the query has no data: to re-read such a list, await cancelQueries then invalidateQueries one reload at a time and repeat for anything that arrived meanwhile (apps/ui/src/lib/watches.ts takeWatches) (boros#797)
- apps/ui/src/tokens.test.ts treats any '#' followed by 3-8 hex-like characters as a raw colour, so never write an issue reference like boros#1709 in a UI source comment (boros#1709)

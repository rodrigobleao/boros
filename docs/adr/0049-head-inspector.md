# 0049. Head inspector: read-only inspection tools for heads, the judge and rescue

- Status: accepted
- Date: 2026-12-09

## Context

Heads, the judge and rescue sessions answer questions about boros's own work: why a card is blocked, what its fang
did, which notification the user got. That state lives in the heart (its card cache, sessions and their messages,
notifications, the digest) and in `state.db`, transcripts and logs, which the sandbox keeps unreadable to every
session's file tools (ADR 0003). The status files (ADR 0012) carry a summary only, so sessions guessed or asked the
user for facts boros already had.

## Decision

boros gives heads (every chat, the global head included), the judge and rescue sessions a set of **read-only
inspector tools** that run inside the heart's process (`apps/heart/src/inspector`):

- Each tool is a runtime-neutral `InspectorTool` (name, description, zod input, handler). Tools come from per-group
  modules (cards, sessions, notifications) collected by one registry; a new group needs no change elsewhere.
- Tools only read: they get the database through its reads alone and the heart's services narrowed to their read
  methods. A test runs every tool against a seeded state and checks that nothing changed.
- Every answer passes through `maskSecrets` and is cut into pages of at most 20000 characters, with a cursor for the
  next page.
- A project's session reads its own project only; a global session reads every project.
- The Claude adapter serves them from the SDK's in-process MCP server and allows exactly their names. The Codex
  adapter ignores them for now; it gets them when Codex can call in-process tools.
- Fangs, reviewers and research sessions get none: what they need is in their brief, and they must stay focused on
  the card's code.
- The sandbox policy is unchanged: `state.db`, transcripts and logs stay unreadable to sessions' file tools; the
  inspector is the only way to their content, and it masks and pages it.

## Consequences

- Heads look things up instead of guessing or asking the user (`brain/head.md`), and the judge and rescue can read
  a card's history.
- Answers are snapshots: a cursor is an offset into the answer as computed at each call, so a page can shift when
  the state changes between calls.
- Codex heads lack the tools until its adapter exposes them; anything a head relies on must still work without them.
- New tool groups (usage, updater, interviews) are added in `apps/heart/src/inspector` only, and must stay read-only.

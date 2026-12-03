# 0002. Node's built-in SQLite

- Status: accepted
- Date: 2026-12-03

## Context

better-sqlite3 needs a native build that failed in the build environment, and Drizzle added a layer without need.

## Decision

Use `node:sqlite` with versioned SQL migrations (`apps/heart/src/db`).

## Consequences

No native build step. The module is still marked experimental in Node; its warning is silenced in the launcher.

# 0015. Executors may write their tools' fixed /tmp lock folders

- Status: accepted
- Date: 2026-12-04

## Context

pnpm 11 and later lock their stores in fixed folders, `/tmp/pnpm-store-operation-locks-<uid>` and
`/tmp/pnpm-dir-locks-<uid>`, ignoring `TMPDIR` and `PNPM_HOME`. The executor sandbox does not allow `/tmp`, so
`pnpm install` failed in every card (`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`) even with the per-project caches of
ADR 0011, and pnpm could not switch to the version a project pins.

## Decision

A cache entry in `sandbox.cacheDirs` may list `locks`: folders directly under `/tmp`, with `{uid}` for the user's
id. Executors of every project may write them. The defaults list pnpm's two. Before every session the heart makes
sure each is a real directory and removes any symbolic link inside it.

## Rejected

- Opening `/tmp` or the user's pnpm home: an executor could leave files or a modified pnpm that later run outside
  any sandbox.
- Pointing pnpm elsewhere: it offers no setting for these folders.

## Consequences

The lock folders are shared by every project and by the user's own pnpm. They hold only lock files; a planted link
is what could make an unsandboxed run write elsewhere, and links are removed before each session. A tool that needs
another fixed folder is added to `locks` in the settings, which only accept folders directly under `/tmp`.

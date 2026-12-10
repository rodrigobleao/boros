# 0005. Cards restart after a heart restart

- Status: superseded by [0031](0031-durable-resume-after-restart.md)
- Date: 2026-12-03

## Context

Agent sessions do not survive a restart of the heart (upgrade, crash, reboot).

## Decision

On start, the heart ends the previous sessions, releases their leases and puts their cards back in Ready; they run again from the default branch.

## Consequences

Half-done work of an interrupted card is redone; no resume in v1.

Superseded by [ADR 0031](0031-durable-resume-after-restart.md): an interrupted card keeps its status and resumes its
agent session in its worktree.

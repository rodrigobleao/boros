# 0003. One sandbox policy, translated per runtime

- Status: accepted; isolating sessions in a card's worktree is partly superseded by [0044](0044-container-per-card.md)
- Date: 2026-12-03

## Context

macOS cannot nest sandboxes, so a single outer boros sandbox around vendor CLIs that sandbox themselves is not possible.

## Decision

One boros policy (writable, readable, denied paths, domains, commands) is translated into each runtime's own OS sandbox, and `boros doctor --isolation` proves it per runtime. A runtime that fails never executes cards.

## Consequences

Isolation depends on each vendor's sandbox being correct; the isolation test is the guard.

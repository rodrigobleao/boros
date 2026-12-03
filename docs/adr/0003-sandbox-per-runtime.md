# 0003. One sandbox policy, translated per runtime

- Status: accepted
- Date: 2026-12-03

## Context

macOS cannot nest sandboxes, so a single outer BOROS sandbox around vendor CLIs that sandbox themselves is not possible.

## Decision

One BOROS policy (writable, readable, denied paths, domains, commands) is translated into each runtime's own OS sandbox, and `boros doctor --isolation` proves it per runtime. A runtime that fails never executes cards.

## Consequences

Isolation depends on each vendor's sandbox being correct; the isolation test is the guard.

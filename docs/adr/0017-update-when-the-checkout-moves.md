# 0017. BOROS restarts onto its checkout whenever it moves

- Status: accepted
- Date: 2026-12-04

## Context

ADR 0014 updates the heart after merges that BOROS itself performs. A merge with `gh` or a `git pull` also moves
the checkout the heart runs from, so the updater found nothing to pull and the running heart stayed on old code
until someone restarted it by hand.

## Decision

The heart remembers the commit it booted from and checks every minute whether its checkout moved on the default
branch, clean, by any means. If so, once no card, rescue or adoption is running, it proves the new code loads and
restarts onto it, as in ADR 0014. A version that does not load is never retried; when something other than BOROS
moved the checkout, BOROS leaves it there and keeps running the old code. Work on another branch is ignored.

## Consequences

The running heart follows its checkout without manual restarts. Whoever works in that checkout should do it on a
branch: moving its default branch restarts BOROS within a minute.

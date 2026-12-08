# 0019. The old boros-catalog key is no longer read

- Status: accepted
- Date: 2026-12-04
- Superseded in part by: [0046](0046-adoption-by-content.md) (the `boros-prey: <item>@<version>` key in adopted files:
  adoption is recognised by content)

## Context

ADR 0018 kept reading the `boros-catalog` key in adopted files during the move to `boros-prey`. Every adopted file
already carries the new key, boros is the only project with adoptions, and the user wants no support for the old
name: GitHub's redirect from the old repository name was removed as well.

## Decision

Only `boros-prey: <item>@<version>` marks an adopted file. Migration 2 stays: it has shipped, and a new database
still needs it to reach the current schema.

## Consequences

A file still tagged `boros-catalog` counts as not adopted: offering it again in the interview or evolve updates it.

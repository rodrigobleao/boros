# 0018. boros in lowercase, and the catalog becomes prey

- Status: accepted
- Date: 2026-12-04
- Superseded in part by: [0046](0046-adoption-by-content.md) (the `boros-prey: <item>@<version>` key in adopted files:
  adoption is recognised by content)

## Context

The user wants the tool's name written in lowercase everywhere, and the catalog named in line with the snake: what
the snake hunts and eats.

## Decision

- The name is written `boros` in all text: the UI, prompts, documents, comments, messages and records, including
  earlier ADRs and changelog entries. Identifiers keep their convention: `BOROS_HOME`, `BOROS_SLUG` and the other
  constants and environment variables stay uppercase.
- The catalog is now **prey** (singular and plural alike): the `boros-prey` repository and folder, the `boros-prey`
  project slug, the Prey page, prey items, and the `boros-prey: <item>@<version>` key in adopted files.
- Files adopted before the rename keep working: the heart also reads the old `boros-catalog` key. The database
  renames `catalog_usage` to `prey_usage` and moves records of the old slug to the new one (migration 2).

## Consequences

Closed cards of the old `boros-catalog` project no longer show on the prey board; they stay on GitHub. Anything a
person set up with the old `BOROS_CATALOG_DIR` variable must use `BOROS_PREY_DIR`.

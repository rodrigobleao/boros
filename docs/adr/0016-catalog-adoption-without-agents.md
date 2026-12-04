# 0016. Catalog items are adopted by the heart, without agents

- Status: accepted
- Date: 2026-12-04

## Context

Each accepted catalog item became a card: a worktree, a fang to copy one or two Markdown files, a review, CI and
its own merge. Adopting six items cost about 650k tokens and four dollars, and the cards stalled on checks that
prove nothing for documents (`pnpm check` cannot lint Markdown).

## Decision

The head asks for `adopt_items` with a list of `<item>@<version>` at the catalog's current versions, confirmed by
the user with a tap. The heart validates every item (it exists, the version is current, it has files), records an
`ADOPT-N` card, copies the files itself (identical to the catalog, through the same checks as a fang's catalog copy:
plain paths, no settings files, no links), and commits one item per commit on one branch. One review and green CI
gate the merge, through the merge queue. A file the project changed since adopting it is never overwritten: that
item is left out and reported, and adapting it needs a card. Items whose install notes apply to the project, and
recipes, still become cards. The scheduler never runs `ADOPT-N` cards, and a restart cancels an unfinished one.

## Consequences

Adopting or updating untouched items takes one review instead of a fang and a review per item. The head judges
whether an item's install notes apply; the heart guarantees nothing the project changed is lost. Acceptance
criteria ask for the project's checks only on cards that change code, configuration or tests.

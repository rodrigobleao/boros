# 0075. The board's type field is named `Card type`

- Status: accepted
- Date: 2026-12-11
- Supersedes in part: [0074](0074-spec-card-native-fields.md) (the name of its `Type` field)

## Context

ADR 0074 added two single-select fields to every project board, `Type` and `Risk`. GitHub Projects reserves `Type`
for its built-in issue type field and refuses a custom field with that name ("Name cannot have a reserved value").
boros creates the board's fields when it first writes a card, so with v0.4.26 every card creation failed, the head's
and the heart's own (follow-ups, splits) included.

## Decision

The field is named `Card type`, like `Card status` (which avoids the built-in `Status`). `Risk` keeps its name. The
test fake refuses the names of a board's built-in fields, so a reserved name fails in tests before it reaches GitHub.

## Consequences

- Boards that never got a `Type` field get `Card type` at the next card write; nothing to migrate.
- A new board field must not use a built-in field's name (Title, Assignees, Status, Labels, Linked pull requests,
  Milestone, Repository, Reviewers, Parent issue, Sub-issues progress, Type, Tracks, Tracked by).

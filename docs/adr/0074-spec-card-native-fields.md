# 0074. Type and risk of spec-backed cards on the board

- Status: accepted
- Date: 2026-12-11
- Extends: [0037](0037-github-native-fields.md) (the board's fields, and where type and risk live)
- Superseded in part by: [0075](0075-board-field-card-type.md) (the `Type` field is named `Card type`)

## Context

ADR [0036](0036-spec-kit-specs.md) writes every request as a Spec Kit spec and turns each phase of its `tasks.md` into
a card. A spec-backed card's write scope, dependencies and acceptance come from the spec merged on the default branch,
so its issue needs no `boros-card` block: it names its spec folder and phase on one line
(`` Spec: `specs/001-albums`, phase `US1` ``).

ADR 0037 keeps type and risk in that block. The organization issue type holds the type only when the owner is an
organization with issue types, and risk has no native place at all. Without a block, a spec-backed card would lose
both.

## Decision

**Every project board gets two more single-select fields, `Type` (the card types) and `Risk` (low, medium, high),
and a spec-backed card's type and risk are stored there.**

- The fields are created on first use and get missing options later, like `Card status`, `Priority` and `Lane`.
- Spec-backed cards: type and risk are written to the board on every write and read from it. While a project is
  still on labels (no `project` scope), they are read from the `type:` and `risk:` labels instead. A field someone
  cleared on GitHub reads as `feat` and `high` risk, the cautious default, so the card stays listed.
- Legacy cards (with a block) do not change: type and risk stay in the block, the organization issue type is still
  set, and their `Type` and `Risk` fields are left empty.
- The organization issue type is still set for spec-backed cards too, where the owner has issue types.
- A spec-backed card has no token budget (principle 11) and no rank, which has no native place.

Everything else in ADR 0037 holds.

## Rejected alternatives

- **A small block or a front-matter line for type and risk:** it would bring back boros-only text into issues that
  ADR 0036 meant to keep plain.
- **Labels for type and risk:** ADR 0037 removed boros labels from repositories.

## Consequences

- People can see, filter and change a spec-backed card's type and risk on the board.
- Each board write sets two more fields for spec-backed cards (a few more GraphQL calls).
- Board fields are matched by name: renaming `Type` or `Risk` on GitHub makes boros create them again, as for the
  other fields.

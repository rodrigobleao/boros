# 0020. Backlog cards in two lanes

- Status: accepted; how a backlog card changes is superseded by [0038](0038-head-edits-backlog-cards.md)
- Date: 2026-12-04

## Context

Every card was created Ready, after an interview, with a write scope, acceptance criteria and a budget, and the
scheduler could start it at once. Ideas for later had nowhere to live: either they were planned in full too early, or
they stayed in the chat and were forgotten. Nothing on the board said what comes next and what is only a someday.

## Decision

A card may be in the **backlog**: `CardStatus` gains `backlog`, and a card carries `backlog: "near-term" |
"long-term"` (its lane) and an optional `description` while it is there.

- The scheduler never starts a backlog card: only `ready` cards are ready (`isReady`), so `bite`, `eat` and Always
  Feasting skip it.
- `create_cards` accepts backlog cards with only `id`, `title`, `repo`, `type`, `description` and `backlog`; the
  heart fills the rest with empty lists, low risk, `v1` and the default budget. On GitHub the issue has
  `status:backlog` and a `backlog:<lane>` label; the lane and the description are also in the issue body.
- Write scope and acceptance criteria may be empty only in the backlog. The shared `Card` schema allows empty
  lists; ready cards are validated with `WriteScope` and `Acceptance` (never empty) when created or promoted, and an
  issue that is not in the backlog and has no write scope is ignored.
- The new card action `promote_card` (a tap, like the others of ADR 0012) gives a backlog card the fields its
  interview decided (risk, write scope, acceptance criteria and budget at least), moves it to Ready, recomputes the
  effective risk and rewrites the issue.
- The board shows two columns, Near-term and Long-term, before Ready; the head's status file lists each backlog
  card with its lane, title and description.

## Consequences

Ideas can be recorded in seconds and planned when they are due, without risk of a fang starting them half-defined.
Code reading a card's `writeScope` or `acceptance` must not assume they are non-empty unless the card is past the
backlog. A backlog card changes only by promotion or cancellation: `update_card` is for cards already planned.

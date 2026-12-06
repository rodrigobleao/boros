# 0028. Operating principles live in the project

- Status: accepted
- Date: 2026-12-06

## Context

The rules for how boros should run were set by its user in chat conversations: never stop, recover blocked cards by
itself, fix errors proactively, decide and be audited afterwards. They lived only in those conversations, in card
descriptions and in a research report outside the repository. A card that did not happen to mention one could undo
it, and nothing in the project reminded the agents.

## Decision

The operating principles are kept in `docs/principles.md`, numbered, each with when it was set and the cards that
carry it out. They bind every card that changes how boros plans, schedules, runs, reviews, merges, notifies or
recovers. `AGENTS.md` points to them, so fangs and reviewers of the boros project read them as project rules.

When the user states a principle or a lasting preference about how boros should operate, in any chat, the head
records it: it proposes the edit to `docs/principles.md` (and an ADR when it is a decision that is hard to reverse)
as a card of the boros project, in the user's words translated to English.

## Consequences

- A reviewer of a boros card can reject a change that contradicts a principle, citing it.
- Principles change only through a new edit of the document (and an ADR when needed), never silently in a card.
- The document can grow stale; the head reads it when planning boros cards and proposes edits when a card
  changes what a principle says.

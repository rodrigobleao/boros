# 0088. One read model per card

- Status: accepted
- Date: 2026-12-13

## Context

What happened to a card is spread over several readers: `GET …/history` (attempts), `GET …/timeline` (phases), and
tables nobody serves together (`card_stops`, `review_findings`, `merge_outcomes`, the follow-ups a card's findings
filed). A screen telling a card's whole story would call each and stitch them, and each reader derives its own picture
of the same events.

## Decision

A card has one read model, its **story**: `GET /api/cards/:project/:id/story`, the `CardStory` schema of
`packages/shared/src/card-story.ts`. It holds the attempts, the phases, the status changes, the stops with how each
ended, the review findings in full, the merge outcome and the follow-ups.

The story is a projection of the event log (ADR 0072), kept by the named consumer `card-story`
(`apps/heart/src/card-story/projection.ts`). Each event of a card rebuilds that card's story from the log and the rows
the heart records beside it, and stores it in `kv` under `card-story:<project>/<card>`. The consumer's cursor in
`event_consumers` carries the projection over a restart; `CardStories.rebuild` forgets the stories and rewinds the
cursor, and the log produces them again. Nothing else is a source of truth: the stored story can always be thrown away.
`history` and `timeline` stay as they are; the story builds on their readers and does not replace them.

## Consequences

- One request and one schema for a card's whole story; a new fact about a card is added to this projection.
- What depends on the moment of reading is never taken from the stored story: the endpoint measures open phases
  (duration, tokens, cost) up to the time of the reading, as the timeline does, and reads each follow-up's current
  status, which no event of this card announces.
- Any other fact changes the story only when an event of the card follows it (stops, findings and merges are always followed by
  a status change or `card.merged`); a card with no event yet is built on read.
- Storing in `kv` needs no migration; if stories grow large a table of their own is an additive follow-up.

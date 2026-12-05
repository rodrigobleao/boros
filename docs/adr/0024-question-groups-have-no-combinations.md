# 0024. Question groups have no combinations

- Status: accepted
- Date: 2026-12-05
- Supersedes: the combinations part of [0021](0021-structured-interview-questions.md); the rest of it stands

## Context

ADR 0021 let a group carry named combinations, sets of answers that fill in several questions at once, and had the
heart put an `All recommended` one first. The questions form now starts with the recommended option of every
question already chosen, so accepting all recommendations needs no combination, and the form offers no other.

## Decision

A question group is a title and its questions. `QuestionGroup` in `packages/shared/src/protocol.ts` has no
`combinations`, and the heart adds none to the questions it publishes or lists.

- A `boros-questions` block that still has a `combinations` field in a group is accepted, and the field is dropped
  without being validated. Stored messages are parsed again each time they are listed, so old blocks must keep
  working.
- Any other unknown field is still rejected.

Rejected: refusing the field as unknown. Every stored block that has it would turn back into plain text.

## Consequences

The protocol and its validation are smaller. A head that still writes combinations gets no error, and the user
never sees them.

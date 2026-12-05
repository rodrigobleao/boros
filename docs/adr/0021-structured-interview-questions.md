# 0021. Structured interview questions

- Status: accepted
- Superseded in part by: [0024](0024-question-groups-have-no-combinations.md) (combinations)
- Date: 2026-12-05

## Context

Interview questions reach the user as free text, often on a phone, and answering a round means typing each choice.
A client can offer taps only if questions arrive as data. Any AI runtime must be able to send them, so the format
cannot depend on one vendor's tools.

## Decision

A head asks structured questions with a fenced `boros-questions` block of JSON in its message, like its other
blocks. The schema is `InterviewQuestions` in `packages/shared/src/protocol.ts`:

```json
{"groups": [{"title": "Storage",
  "questions": [{"id": "db", "text": "Which database?",
    "options": [{"label": "SQLite", "detail": "built in"}, {"label": "Postgres"}],
    "recommended": 0, "reason": "No extra service to run."}],
  "combinations": [{"name": "Scale first", "answers": {"db": 1}}]}]}
```

- One or more groups, each with a title and 1 to 10 questions. A question has an `id` (letters, digits, `-`, `_`;
  unique in the block), 2 to 4 options (`label`, optional `detail`), the `recommended` option and a one-line `reason`.
  Option indexes start at 0.
- A group has up to 2 named `combinations` mapping ids of its own questions to option indexes; one may cover only
  some of them. Unknown fields, unknown ids and out-of-range indexes are rejected. The last block of a message counts.
- The heart adds the parsed groups to the chat message as `questions`, when it publishes it and when it lists a
  session's messages. In each group it puts the combination `All recommended`, built from the recommended options,
  before the head's own; that name is reserved.
- Only the text is stored: `questions` is derived on the way out, so there is no schema migration.
- An invalid block leaves the message as plain text, and the head gets the reason with its next input, as for a
  rejected action.
- The answer is an ordinary user message. The heart does not parse it.

Rejected:

- An `ask_questions` action: actions are privileged requests the heart executes; a question is message content.
- A Markdown convention: there is no schema to validate, so a small slip silently changes what the user is offered.
- The UI parsing the raw text: every client would repeat parsing and validation, and the head would not learn of
  errors.
- A `boros-answers` block: plain text is already clear to a head, and the user stays free to answer in their words.

## Consequences

Clients can render questions as a form, and one that ignores `questions` still shows the block as text. Heads emit
the block only after the UI renders it, so their rules in `brain/` do not ask for it until then. The heart parses
head messages again each time it lists them, so a later change to the schema must keep accepting old blocks or they
are shown as text only.

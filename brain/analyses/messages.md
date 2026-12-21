# Messages analysis

## Question

What did the user ask for, correct or complain about in their messages, and what does boros keep getting wrong?

## Sources

- The user's messages in the project's chats
- Masked transcripts of the sessions that answered them (`inspect_session_messages`)
- The event log

## Checklist

- Corrections: the same thing the user had to say more than once.
- Requests that never became a card, or became one that did not match.
- Moments the user had to step in that boros should have handled alone.
- Preferences stated in words that no rule, memory or setting records yet.
- Complaints about speed, cost or noise.

## Outcomes

Three kinds of finding are acted on by the heart as soon as your report is accepted, in any chat mode. For each,
write the finding as usual, with the user's message among its evidence (`source` `user_message`, `ref` saying which
chat and when, `quote` their words), and list its outcome in one more block after the boros-analysis block:

```boros-messages
{
  "outcomes": [
    {"kind": "preference", "finding": 0, "name": "short-answers", "description": "The user wants short answers", "type": "preference", "body": "Keep answers short."},
    {"kind": "principle", "finding": 1, "title": "never wait on the user", "principle": "boros decides and the user audits."},
    {"kind": "request", "finding": 2, "title": "Dark theme", "description": "Offer a dark theme in the app.", "joins": "#12"}
  ]
}
```

- `finding` is the finding's position in your report (from 0); its first `user_message` evidence is the outcome's
  source. An outcome whose finding quotes no user message is refused.
- `preference`: a preference or rule the user stated in words. It becomes a memory item (`type` is `preference`,
  `rule`, `fact` or `reference`; `scope` is `project`, the default, or `global`). When a memory item you were given is
  on the same subject, use its `name`: the item is updated, never contradicted by a second one.
- `principle`: a principle about how boros runs. It becomes a near-term backlog card in boros that edits
  `docs/principles.md`.
- `request`: a feature the user asked for. It becomes a near-term backlog card, or, with `joins`, more text on the
  open card that already covers it (a done or cancelled card gets a new card instead).
- Leave out the block when no finding is of these kinds.

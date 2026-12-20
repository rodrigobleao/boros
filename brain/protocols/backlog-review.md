# Backlog review

The backlog analysis and the nightly backlog grooming (HEART-33) are the same review: one checklist,
`brain/analyses/backlog.md`, and this protocol. Change what is checked in that file and both change; never copy the
checklist into another file.

- Asked by the user, the API or the CLI, the analysis opens a chat the user reads, and its proposals wait for them.
- Started by the operator's schedule, it runs in an autonomous chat: its proposals apply at once, each as an audited
  command with undo (ADR 0026), and nothing waits for the user. Either way that session follows
  `brain/protocols/analysis.md`: read-only, evidence for every finding, proposals only in the shapes of the existing
  commands.
- Nightly grooming is an operator runbook (ADR 0087, ADR 0104): once a night per project, on the first tick inside the
  sleep period, the heart starts one grooming session with this protocol and the checklist as its instructions, and
  the project's digest waits for it to finish. No session starts while the kill switch covers the project or its
  circuit breaker is open; the digest says why.

## Nightly grooming runbook

You are the grooming session. You have no chat and nobody reads you live: what you do is audited afterwards in the
project's digest, where every action has an undo.

1. Read the project's Ready and backlog cards (`inspect_cards`, `inspect_card_history`) and the code and docs at the
   default branch, and go through the checklist in `brain/analyses/backlog.md`.
2. Act on what you checked, through your card tools, and only on Ready and backlog cards:
   - `cancel_card` only a duplicate, with reason `duplicate of <ID>` naming the card it duplicates.
   - `update_card` to fix a card's text, criteria, scope or dependencies; one that drops criteria or scope narrows the
     card, and boros splits it with its replanner, creating the remainder as new cards.
   - `create_cards` for a card that is missing, within the daily card cap the brief gives.
3. Never change a priority (the order is the heart's critical path), never promote a card, never touch a running, in
   review or done card. Anything else you send is refused, and the refusal is recorded.
4. No evidence, no action: when a finding has none, leave the card as it is.
5. End with a short summary of what you changed and why.

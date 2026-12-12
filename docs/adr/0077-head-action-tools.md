# 0077. Head actions run as tools

- Status: accepted
- Date: 2026-12-12
- Supersedes: [0049](0049-head-inspector.md), only where it says every tool handed to a session reads

## Context

A head asked for card and operator actions with fenced `boros-action` blocks. The heart ran them after the turn, so
the head never saw a result in the turn and could not build a second action on the first (the cards a `create_cards`
made, a refusal's reason). ADR 0049 gave heads in-process tools, but decided they only read.

## Decision

- Heads (every chat, the global head included) also get **action tools**, one per head action, named
  `boros_<action>`, with the action's own schema as input. Judges, rescue, fangs and reviewers get none.
- The inspector tools stay read-only, as ADR 0049 decided. Action tools are a separate group that shares the tool
  contract and carries `readOnly: false`, so a runtime never marks one as read-only.
- A tool call runs as a persisted one-action batch, exactly like a block: the same checks, undo log and digest, and
  the same recovery after a restart. It returns the result, the reason of a refusal or failure, or that the action
  waits for the user's confirmation and runs when they confirm. `boros_create_cards` returns the new cards' ids.
- Whether the user asked for an action (FIX-232) is who started the turn it comes from, which the session manager
  records when it sends the turn (`SessionManager.turnSource`): the turn in progress for a tool, the turn that ended
  for its reply's blocks. A batch reads it once, when it opens, and keeps it with each action, so the heart's own
  notes in the chat (a failed, refused or skipped action) and a restart never change it. It is never guessed from
  the chat's messages, except for a batch stored before this decision.
- A runtime that cannot expose tools keeps the fenced blocks, which stay valid for every head.

## Consequences

- A head can chain actions in one turn from real results; `brain/head.md` says to call the tool when there is one.
- A new head action is a tool with no other change; supervisors relay the tools by name like inspector tools.

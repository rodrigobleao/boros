# 0012. The head sees and acts on cards

- Status: accepted
- Superseded in part by: [0026](0026-audit-instead-of-approval.md) (the tap on card actions, replaced by an audit in
  the digest; only `adopt_items` keeps the tap)
- Date: 2026-12-04

## Context

The head could read code, docs and issues, but not the state of running cards: which fang is waiting and for what,
the last error, the budget used, the files changed. Answering fangs, cancelling duplicates and fixing a card's
criteria or budget were manual steps in the board and in each fang's tab, even when the head already knew what to do.

## Decision

**Visibility.** The heart keeps masked status files per project in `~/.boros/status/<project>/`, refreshed on every
card or session event:

- `cards.md`: every unfinished card with its status, the question of a waiting fang, the last error, tokens against
  the budget, files changed in its worktree and the last fang report.
- `<CARD>.transcript.md`: the last 50 transcript entries of each active card.

Everything is passed through `transcripts/mask.ts`. A project's head reads its own folder; the global head reads all
of them; fangs and reviewers read none (the folder is in their sandbox's denied reads). A short summary of stuck cards
and why is sent to the head before a user message whenever there is one, with the outcome of its confirmed actions.

**Actions.** Three new head actions:

- `reply_fang` answers a waiting fang (or steers a working one).
- `cancel_card` cancels an unfinished card. A running card stops at its next step; its uncommitted work is committed
  to its branch before the worktree is removed.
- `update_card` changes acceptance criteria, dependencies, write scope or token budget of an unfinished card,
  rewrites its issue, and a running card picks up the change. Risk, repository and type never change.

They appear in the chat and run only after the user confirms with a tap (a passkey session, no biometrics). Merges
of high-risk cards, releases, new projects and authored writes to protected paths still need Face ID / Touch ID.

## Rejected

- Full transcripts: they would expose secrets the mask does not catch and bloat the head's context.
- An `inspect_card` action answered on the next turn: slower than reading a file.
- Visibility without actions: the user would keep doing the work by hand.

## Consequences

The head reads excerpts of sessions, so the mask is now part of the security boundary. The head can affect running
cards, but only after the user's confirmation.

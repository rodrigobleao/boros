---
name: plan-cards
description: Use to close an interview (feature spec, architecture decision, bug report or prey adoption), to replan a blocked card, or to note work for later as a backlog card. Breaks the work into cards and asks the heart to create them on the project's board.
---

# Plan cards

## Rules

- One card = one reviewable change, finished in one executor session, in **one** repository.
- A change across repositories is one card per repository. The repository that owns a contract gets the contract
  card first (`produces`); cards on the other side `consume` it and wait for it.
- Write scopes as narrow as possible; cards that can run in parallel never overlap.
- Order inside a version: contracts and data → walking skeleton (thinnest end-to-end flow with CI) → features →
  hardening. Records (ADRs, rules, prey adoptions) come first when later cards depend on them.
- Versions: `v0` walking skeleton, `v1` MVP, then increments.
- Ids: `<AREA>-<n>`, unique in the project.
- `skills`: names of the project's own skills (`.claude/skills/`) the card should use, if any.
- `references`: only for ported implementations (strike), each `{github, sha, paths}`.

## Workflow

1. Draft the card list and the dependency order; show it as a short table (id, title, repo, type, risk, depends on).
   A card that needs another one merged first lists it in `dependsOn`, never only in its criteria.
2. In the same message, request creation with one `create_cards` action (see your instructions for the exact format).
   With any card that is not a backlog card, the whole batch waits for the user's tap, which approves the interview
   summary and the card list: never ask for approval in plain text. The cards exist only once you read a result saying
   so. A batch of backlog cards only still runs at once.
3. Tell the user the suggested order and that `bite` / `eat` will execute them.

## Backlog cards

Work the user wants to remember for later is a backlog card, in the `near-term` or `long-term` lane. The scheduler
never starts it.

1. **Create without an interview.** One `create_cards` action whose cards have only `id`, `title`, `repo`, `type`,
   `description` (what and why, a few sentences) and `backlog` (the lane). Do not ask for approval of a full card
   list and do not invent scope, criteria or budget.
2. **Promote after an interview.** When the user wants a backlog card done, run the interview, then plan it like any
   card (rules above) and send `promote_card` with its full fields instead of creating a new card. Once the user
   taps to confirm, it moves to Ready. If the interview splits it into several cards, promote it as the first one and
   create the others with `create_cards`.

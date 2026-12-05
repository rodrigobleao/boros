---
name: plan-cards
description: Use to close an interview (feature spec, architecture decision, bug report or prey adoption), to replan a blocked card, or to note work for later as a backlog card. Breaks the work into cards and asks the heart to create them on the project's board.
---

# Plan cards

## Rules

- One card = one reviewable change, finished in one executor session, in **one** repository.
- A change across repositories is one card per repository. The repository that owns a contract gets the contract
  card first (`produces`); cards on the other side `consume` it and wait for it.
- Write scopes as narrow as possible; cards that can run in parallel never overlap. Cards whose write scopes overlap
  must have a dependency between them (direct or through other cards); never rely on the scheduler's queue order.
- Order inside a version: contracts and data → walking skeleton (thinnest end-to-end flow with CI) → features →
  hardening. Records (ADRs, rules, prey adoptions) come first when later cards depend on them.
- Versions: `v0` walking skeleton, `v1` MVP, then increments.
- Ids: `<AREA>-<n>`, unique in the project.
- `skills`: names of the project's own skills (`.claude/skills/`) the card should use, if any.
- `references`: only for ported implementations (strike), each `{github, sha, paths}`.

## Workflow

1. Draft the card list and the dependency order. A card that needs another one merged first lists it in `dependsOn`,
   never only in its criteria.
2. Before sending cards, check them against every unfinished card in the status file, not only the new ones (see
   "Hidden dependencies"). Then show the list as a short table (id, title, repo, type, risk, depends on).
3. In the same message, request creation with one `create_cards` action (see your instructions for the exact format).
   With any card that is not a backlog card, the whole batch waits for the user's tap, which approves the interview
   summary and the card list: never ask for approval in plain text. The cards exist only once you read a result saying
   so. A batch of backlog cards only still runs at once.
4. Tell the user the suggested order and that `bite` / `eat` will execute them.

## Hidden dependencies

Write scopes that do not overlap do not make two cards independent.

- Look for dependencies a write scope does not show: a type, schema or contract one card changes and another uses; a
  file one card creates and another reads. Express each as `dependsOn`, ordering the cards so every intermediate
  `main` (after each single merge) still passes the checks.
- When a new card is a prerequisite of an existing unfinished card, send `update_card` adding the new card to that
  card's `dependsOn`, together with the new cards. The list you send replaces the whole one: start from its current
  list in the status file. Put `create_cards` first and ask the user to confirm it first: the heart refuses a
  dependency on a card that does not exist yet.
- When that existing card is already in progress, in review or done, do not only create the new card: tell the user
  and propose how to proceed (cancel it with `cancel_card`, replan it, or answer its fang with `reply_fang`). A done
  card cannot be changed: propose how to replan the work around what it merged.
- A backlog card takes no `update_card`: give it the dependency in its `promote_card`.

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

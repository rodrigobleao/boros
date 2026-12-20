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
- A Ready card's write scope holds at most `scheduler.scopeCap` entries (20 by default): the heart refuses
  `create_cards` and `promote_card` for a wider card. The files a scope implies (`scheduler.impliedScope`: changelog
  fragment, migrations registry, ADR number, sibling tests, wiring of a new heart or runner module) are added by the
  heart and never counted. Split wider work into cards under the cap, chained by
  `dependsOn`. Before a card starts, a folder glob (`dir/**`) counts as the files it matches on the default branch.
  Name the files a card changes rather than a folder: `<dir>/**` holds every file of that folder and makes the card
  wait for any card on it, so boros narrows a Ready card's folder glob that other Ready or running cards also write
  to concrete files (by the card's text, or by the judge) before it may start.
- A card that changes a setting or a behaviour updates the docs that describe it, in the same pull request: put the
  docs that mention the changed identifiers in its write scope (search for them), never the lesson files
  (`.claude/rules/lessons/**`).
  Do not plan a separate docs card for it.
- An accepted ADR is never edited: a change that contradicts one carries a new ADR that supersedes it.
- Order inside a version: contracts and data → walking skeleton (thinnest end-to-end flow with CI) → features →
  hardening. Records (ADRs, rules, prey adoptions) come first when later cards depend on them.
- An ADR records a decision. A new ADR's number in a card is provisional: the merge assigns the final one (ADR 0065).
  Name it in the write scope as `docs/adr/*-what.md`, and in other cards by its title until it merges.
- Versions: `v0` walking skeleton, `v1` MVP, then increments.
- Ids: a card is its GitHub issue and the heart assigns its number. The `id` of a new card is only a batch
  placeholder (written `NEW-?1`, `NEW-?2`, unique in the message), also used in `dependsOn` between new cards and in
  write scopes (`brain/changelog.d/NEW-?1.md` becomes `web-12.md`); take the final references (`#12`) from the
  action's result. The heart refuses new cards whose dependencies would form a cycle. In `dependsOn`, name an existing card by `#12`, `repo#12`
  or its old `AREA-N` id; write `repo#12` when two repositories of the project have an issue 12, or the heart rejects
  the bare `#12` as ambiguous. The `card` of `update_card` and `promote_card` takes the same references.
- `priority`: `critical`, `high`, `normal` (the default, leave it out) or `low`, and an optional `rank` (1 first)
  among cards of the same level: the scheduler starts Ready cards by level, then rank (ADR 0070). Keep `critical` for
  what is truly urgent (a critical bug, an outage).
- Acceptance criteria: never write "CI is green" or "the project's checks pass"; the merge gate proves them and no
  test can cover them.
- State rules: detect a card whose code has **states with transitions, concurrency (two requests or processes on
  the same thing), retries or confirmations** (an apply/skip button, a queue, a job that can be restarted). Such a
  card carries, in its description or in its ADR (a task writing it, first, in a spec), a **state-rules table**: the
  states, the allowed transitions, and the outcome of a **duplicate**, a **late** and a **failed** request for each
  state. A criterion names the table's rows that tests must cover. Never plan such a card without it
  ([ADR 0112](../../docs/adr/0112-state-rules-before-code.md)).
- `skills`: names of the project's own skills (`.claude/skills/`) the card should use, if any.
- `references`: only for ported implementations (strike), each `{github, sha, paths}`.

## Workflow

1. Draft the card list and the dependency order. A card that needs another one merged first lists it in `dependsOn`,
   never only in its criteria.
2. Before sending cards, check them against every unfinished card in the status file, not only the new ones (see
   "Hidden dependencies"). Then show the list as a short table (id, title, repo, type, risk, depends on).
3. In the same message, close a feature, bug or decision interview with one `create_spec` action (ADR 0036; see your
   instructions for the exact format), one spec per repository touched: `spec.md` (prioritized user stories with
   Given/When/Then scenarios), `plan.md`, `tasks.md` grouped by phase with the exact file paths each task writes, and
   `contracts/` when a contract changes. The heart derives one card per phase, with the phases' `dependsOn` from the
   spec's order, and none starts before the spec's docs pull request merges. The spec replaces the cards' write
   scopes and criteria: the rules above (narrow scopes, docs in the scope, dependencies, scope cap) apply to each
   phase's tasks. Use one `create_cards` action only for backlog cards and work that has no spec (a prey proposal, a
   replan). Both run at once; the user audits them in the project's digest and may undo them (ADR 0026). Never ask
   for approval in plain text. The cards exist only once you read a result saying so.
4. Tell the user the suggested order and that `bite` / `eat` will execute them.

## Hidden dependencies

Write scopes that do not overlap do not make two cards independent.

- Look for dependencies a write scope does not show: a type, schema or contract one card changes and another uses; a
  file one card creates and another reads. Express each as `dependsOn`, ordering the cards so every intermediate
  `main` (after each single merge) still passes the checks.
- When a new card is a prerequisite of an existing unfinished card, send `update_card` adding the new card to that
  card's `dependsOn`, together with the new cards. The list you send replaces the whole one: start from its current
  list in the status file. Put `create_cards` first in the message: the heart runs the actions in order and
  refuses a dependency on a card that does not exist yet. Name the new card by its placeholder.
- When that existing card is already in progress, in review or done, do not only create the new card: tell the user
  and propose how to proceed (cancel it with `cancel_card`, replan it, or answer its fang with `reply_fang`, or its
  waiting reviewer with `reply_reviewer`). A done
  card cannot be changed: propose how to replan the work around what it merged.
- A backlog card takes the dependency the same way, with `update_card`: it stays in the backlog (ADR 0039).

## Replanning a blocked card

Blocked-card triage (ADR 0093, ADR 0095) splits a card whose stop shows it is too wide for one run (an
`attempt_cap` stop, or a fang asking for smaller cards) by itself, once, with the replan routine: the card becomes its
first piece (`update_card`) and the others are created after it (`create_cards`), chained by `dependsOn`. Replan a
blocked card yourself only when triage escalated it (the split failed, or a piece is too wide again): apply the rules
above to the pieces, keep the card's id for the first piece so it continues on its branch, and chain the rest.

## Backlog cards

Work the user wants to remember for later is a backlog card, in the `near-term` or `long-term` lane. The scheduler
never starts it.

1. **Create without an interview.** One `create_cards` action whose cards have only `id`, `title`, `repo`, `type`,
   `description` (what and why, a few sentences) and `backlog` (the lane). Do not ask for approval of a full card
   list and do not invent scope, criteria or budget.
2. **Promote after an interview.** When the user wants a backlog card done, run the interview, then plan it like any
   card (rules above) and send `promote_card` with its full fields instead of creating a new card. It moves to Ready at once;
   the user may undo it from the digest. If the interview splits it into several cards, promote it as the first one and
   create the others with `create_cards`. boros promotes by itself (ADR 0073) a near-term backlog card a Ready card
   depends on and, when the current wave is nearly done, the next wave: the lowest milestone that still holds
   near-term backlog cards, until none is left (ADR 0110). A near-term card with its write scope and criteria is
   promoted as it is; one without them is pulled: boros opens its card chat in autonomous mode and the head plans it
   there (head.md, "Backlog cards"). A long-term card is never promoted or started by
   boros (ADR 0109), even as a dependency: a Ready card that depends on one waits until the user promotes it. Send
   `promote_card` for a long-term card, or move it to `near-term`, only when the user asks for it in that chat: either
   is refused in a turn the user did not start.

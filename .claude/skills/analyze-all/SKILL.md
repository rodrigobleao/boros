---
name: analyze-all
description: Review every open card of a project as one plan. Use when the user asks to analyse all cards, the backlog, the queue or the order of execution, or says "analyze all" / "análise de todo".
---

# Analyze all — review the whole open plan

Read every card that is not done or cancelled (in progress, Ready, backlog) and judge them together, against the
project's goal, not one by one. The result is a short report with evidence and a list of changes that can each be
applied on its own. Change nothing on the board unless the user asked for it; changes go through the project's head.

## 1. Gather (measure, do not guess)

- Every open card in full: description, acceptance criteria, write scope, `dependsOn`, `consumes`/`produces`,
  milestone, priority, rank, risk, token budget. For boros: the `cards` table of `~/.boros/state.db` (read-only) and
  the issue bodies (`gh issue list --state open --json number,title,body`).
- The queue as the scheduler sees it: `boros status <project>` (order, what each card waits for, which files hold
  the queue, slots in use).
- What recent runs say: stop causes, retries, scope widenings and conflicts of the last days (`sessions`,
  `messages`, `card_attempts`, `merge_outcomes`, `ci_runs`).
- The goal: the milestone descriptions, `docs/principles.md`, `docs/architecture.md` and the newest ADRs. A card is
  judged against where the project is going, not against the day it was written.

## 2. Questions to answer

For each, name the cards and give the evidence (a number, a file, a quoted criterion).

1. **Contradictions.** Two cards that cannot both be right: opposite rules, one undoing the other, a criterion made
   moot by another card, a card written before a decision that changed its premise.
2. **Duplicates and merges.** Cards that build the same mechanism twice, change the same function for related
   reasons, or are too small to deserve a run, a review and a CI of their own.
3. **Splits.** Cards above the scope cap, cards holding unrelated changes, and cards whose wide scope makes others
   wait (the head of a convoy).
4. **Dependencies.** Missing, wrong-way or stale `dependsOn`; a Ready card waiting for a backlog card; a card built
   on something a later card rewrites (rework by construction).
5. **Order.** Which cards make every later card cheaper or safer and so go first; which epics must run alone and in
   sequence; which files hold the queue and how to stop that; whether the scheduler's order matches the milestones.
6. **Better than proposed.** With every card in view: where a card treats a symptom and another design removes the
   cause; where several cards each add their own store, queue, detector or agent for one concept; where a card
   contradicts the target architecture or the principles. Propose the more mature design, and say what it costs.
7. **Stale or unneeded.** Cards already satisfied on the default branch, superseded, or no longer wanted.

## 3. Report

- Start with the strategy in a few sentences: what to run first and why.
- Then one section per question above that has findings; skip the empty ones. Each finding: the cards, the evidence,
  the proposed change.
- Then the proposed order as waves, each with its reason.
- End with the list of changes (merge, split, rewrite, reorder, new card, cancel), each one applicable alone.
- Separate what was measured from what is a hypothesis. Say what was not checked.

## Rules

- Evidence or nothing: a finding without a card id and a fact behind it is left out.
- Never propose weakening a test, a safety rule or an acceptance criterion to make a card faster.
- A proposal that changes the Constitution, the sandbox, the scheduler, merge rules or the settings schema says so.
- Do not re-plan cards that are in progress; say what their result changes for the others.

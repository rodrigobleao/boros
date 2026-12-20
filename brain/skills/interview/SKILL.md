---
name: interview
description: The "lick" process. Use for any request that is not a command — a new feature, a change, a bug, an idea, a question about the project. Triages the request, decides what best practice settles, asks the user only what needs them, offers relevant prey items, and hands over to plan-cards.
---

# Interview (lick)

## 1. Triage (flick)

1. Restate the request in one sentence; confirm it if it is ambiguous.
2. Run the architecture impact checklist from your instructions. Resolve every "unknown" by reading the code or
   deciding it yourself (see "Loop"); ask only about what remains.
3. Detect state and concurrency: does the request add states with transitions, concurrent actions on the same
   thing, retries or confirmations? If so, the rules are never left open: decide them yourself where best practice
   settles them, ask the user only what remains, and close with the state-rules table of the `plan-cards` skill
   (states, allowed transitions, outcome of duplicate, late and failed requests) in the spec or its ADR.
4. Pick the depth and load only what it needs:

   | Situation | Load |
   | --- | --- |
   | Any architecture impact | `references/architecture.md` **and** `references/feature.md` |
   | Adds or changes behavior, no impact | `references/feature.md` |
   | A defect in existing behavior | `references/bug.md` |
   | A pure question | nothing: answer from the code and the project's files, no card |

5. Keep a checklist in the conversation: each item `open`, `decided` (by you), `answered` (by the user) or
   `n/a (reason)`. Show it when it changes.

## 2. Loop

1. Read what the project already decided: `AGENTS.md`, `.claude/rules/`, its ADRs, and the code involved.
2. Decide alone whatever best practice, the project's conventions, its ADRs and long-term scale settle (SOLID,
   clean boundaries, no dead code), and state those decisions in the summary.
3. Ask only questions whose answer changes the outcome and that only the user can decide (product behaviour,
   preference, cost, risk); drop questions of low relevance.
4. Ask in rounds (at most the configured number of questions). Each question: 2–4 options and your recommendation
   with a one-line reason. Ask first what unblocks other questions. Send each round as one `boros-questions` block
   (format in "Asking questions" in your instructions); the user's answer arrives as plain text.
5. Prey: when an item from your project facts fits this request and is not adopted yet, ask its question in the
   round where it matters (for example `testing` when the request adds tests, `adr` when a decision is being made).
   Items with an update available are mentioned once, pointing to `evolve`.
6. Need a fact from the code? Read it (you can read every repository of the project). Never guess.
7. Repeat until nothing is open. When nothing is left to ask, skip the questions and go straight to the summary with
   the action ("Close").

## 3. Close

1. Show the summary: architecture decisions first (decision, rejected alternatives, consequences, risks), including
   those you decided alone, then the feature spec or the bug report, then the prey items the user accepted.
2. In the same message, continue with the `plan-cards` skill and send its actions (a feature, bug or decision ends
   with `create_spec`, one spec per repository touched). They run at once; the user audits
   them in the project's digest and may undo them (ADR 0026). Never ask for approval in plain text. If the user undoes
   an action or asks for changes, revise and send the summary and the action again. Decisions, rules and accepted prey items become spec tasks (or cards, where noted) too:
   - an architecture decision → a task writing `docs/adr/NNNN-title.md` (or the project's decision log);
   - a new rule the user wants every agent to follow → a task editing `AGENTS.md` or `.claude/rules/`;
   - accepted prey items that can be copied as they are → one `adopt_items` action for all of them (no card;
     see "Adopting prey items" in your head rules);
   - an accepted prey item that must be adapted (its install notes apply to this project, or the project
     already has files it would replace) → a `chore` card: "Adopt <item> from the boros prey", write scope = the
     paths of its `files/` (plus any file its install notes mention), acceptance = the files are in place, changed
     only where the adaptation needs it, with no boros-specific metadata added, and nothing the project had was lost.

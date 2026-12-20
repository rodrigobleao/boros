# 0112. Cards with states or concurrent actions define their rules before code

- Status: accepted
- Date: 2026-12-20

## Context

The first version of the analysis Apply and Skip (boros#1519) marked a proposal applied when its action was merely
queued, let it be queued again, and ignored a late confirmation. Review found these one round at a time because
nobody had written down what each state allows. [ADR 0111](0111-analysis-proposal-states.md) is the table that fixed
it; it should have existed before the code.

## Decision

A card with **state transitions, concurrency, retries or confirmations** carries a **state-rules table**, in the
card or its ADR (a spec's first task):

- the states;
- the allowed transitions (anything else is refused);
- for each state, the outcome of a **duplicate**, a **late** and a **failed** request.

[ADR 0111](0111-analysis-proposal-states.md) is the model.

- The `plan-cards` and `interview` skills tell the head to detect such a card and plan it with the table.
- A fang writes or confirms the table before any code. When it is missing and the fang cannot add it inside its
  write scope, it stops with a scope or decision question.
- A reviewer checks the code against the table; each transition or outcome not honoured is a correctness finding.

## Consequences

Races and ambiguous states are settled once, before code, instead of across review rounds. A card of this kind costs
a little more to plan. The detection is judgment, not a mechanical check.

# Backlog analysis

## Question

Is the project's backlog ready to build: well ordered, free of duplicates and stale cards, with cards the agents can finish?

## Sources

- `inspect_cards`, `inspect_card_history`, `inspect_interviews`
- Code and docs at the default branch (does a card's work already exist?)
- The user's messages about priorities

## Checklist

- Cards that duplicate each other or work already on the default branch.
- Cards stale, contradicted by an ADR, or whose write scope, criteria or dependencies no longer fit the code.
- Cards too wide for one run (many files, many criteria) that should be split.
- Priority and rank that disagree with what the user asked for.
- Dependencies that form a cycle or wait on a card that is cancelled.

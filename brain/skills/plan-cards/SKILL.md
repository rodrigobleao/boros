---
name: plan-cards
description: Use after an approved interview (feature spec, architecture decision, bug report or catalog adoption), or to replan a blocked card. Breaks the work into cards and asks the heart to create them on the project's board.
---

# Plan cards

## Rules

- One card = one reviewable change, finished in one executor session, in **one** repository.
- A change across repositories is one card per repository. The repository that owns a contract gets the contract
  card first (`produces`); cards on the other side `consume` it and wait for it.
- Write scopes as narrow as possible; cards that can run in parallel never overlap.
- Order inside a version: contracts and data → walking skeleton (thinnest end-to-end flow with CI) → features →
  hardening. Records (ADRs, rules, catalog adoptions) come first when later cards depend on them.
- Versions: `v0` walking skeleton, `v1` MVP, then increments.
- Ids: `<AREA>-<n>`, unique in the project.
- `skills`: names of the project's own skills (`.claude/skills/`) the card should use, if any.
- `references`: only for ported implementations (strike), each `{github, sha, paths}`.

## Workflow

1. Draft the card list and the dependency order; show it as a short table (id, title, repo, type, risk, depends on).
2. Wait for approval.
3. Request creation with one `create_cards` action (see your instructions for the exact format).
4. Tell the user the suggested order and that `bite` / `eat` will execute them.

# 0008. The work model, and merge by risk tier

Status: accepted, phase 0.

## Context

In version 0.4 the unit of work was a small, isolated card. Each card paid a fixed cost: several cold
starts, a pull request, remote CI, review and merge. On the path with no problem at all, the agent wrote
code for 0.8 minute and the merge came 15.6 minutes later. Cutting a feature into six cards multiplied the
fixed cost by six and created problems that exist only because of the cut: lists of files predicted weeks
ahead, dependencies, contracts in prose, and cards that contradicted each other.

## Decision

Work has five words.

- An **intent** says the result wanted. It names no code, so it does not go stale.
- A **spec** is written when the intent is pulled, against the current code.
- A **stream** executes it: one branch, one workspace, one writer at a time.
- A **step** ends in a commit that passes the local gates. Only the next step is detailed.
- A **run** is one attempt at a step.

How a change enters the trunk depends on its risk tier.

| Tier      | Entry                                                                           |
| --------- | ------------------------------------------------------------------------------- |
| T0 and T1 | Local merge queue. Remote CI runs after the push, as a net, and does not block  |
| T2        | Pull request opened by boros with the evidence. It merges when remote CI passes |
| T3        | Pull request, remote CI and two reviewers                                       |

A project may fix one mode: always by pull request, for a protected trunk, or always local.

## Consequences

- A feature pays the fixed cost once. Steps share the state of the stream.
- There is no pile of detailed cards to go stale.
- Two large streams in the same area of the code are not scheduled together.
- Small changes are fast. Features get a second check in a clean environment for about a tenth more time.
- There are two entry paths to keep and test.

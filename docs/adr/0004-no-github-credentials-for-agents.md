# 0004. Agents hold no GitHub credentials

- Status: accepted
- Date: 2026-12-03

## Context

An agent with push rights could merge or leak beyond its card.

## Decision

The heart performs every GitHub operation (push, PR, merge, release, issues).

## Consequences

Agents cannot open PRs themselves; everything flows through the runner.

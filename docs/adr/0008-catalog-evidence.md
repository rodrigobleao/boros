# 0008. Evidence for catalog items

- Status: accepted
- Date: 2026-12-03

## Context

A recommendation without proof is an opinion. Full evals were rejected as too heavy for v1.

## Decision

Light evidence in three layers: the catalog's CI validates structure; a recipe's pinned commit must have green CI (checked by the heart, cached); every merged card is recorded with the catalog items its repository had adopted, giving projects, cards and first-pass rate per item.

## Consequences

The first-pass rate is a signal, not a controlled experiment: projects differ. It is shown, never used to auto-adopt.

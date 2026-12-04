# 0007. The prey is its own repository

- Status: accepted
- Date: 2026-12-03

## Context

The prey is half of what boros offers, but it was released with the engine, proposals needed boros itself to be a project, and nobody could use the prey without boros.

## Decision

Move it to `boros-prey`, with its own CI (`pnpm check`) and a Claude Code plugin marketplace generated from its skills. boros reads it from `~/Dev/boros-prey` and registers it as the `boros-prey` project, where every card is high risk.

## Consequences

Two repositories to keep. The prey can be shared or used alone; boros releases no longer carry prey changes.

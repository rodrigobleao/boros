# 0007. The catalog is its own repository

- Status: accepted
- Date: 2026-12-03

## Context

The catalog is half of what BOROS offers, but it was released with the engine, proposals needed BOROS itself to be a project, and nobody could use the catalog without BOROS.

## Decision

Move it to `boros-catalog`, with its own CI (`pnpm check`) and a Claude Code plugin marketplace generated from its skills. BOROS reads it from `~/Dev/boros-catalog` and registers it as the `boros-catalog` project, where every card is high risk.

## Consequences

Two repositories to keep. The catalog can be shared or used alone; BOROS releases no longer carry catalog changes.

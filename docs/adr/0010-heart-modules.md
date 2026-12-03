# 0010. Orchestration, economy and provisioning are separate

- Status: accepted
- Date: 2026-12-03

## Context

The heart's composition root had grown to own the loop, the economy, repository provisioning and catalog proposals.

## Decision

`feast/economy.ts` holds the policy (stop/resume, Always Feasting, fair share), `provisioning/provisioner.ts` creates and fetches things outside BOROS, and the heart loop only asks the economy and starts cards.

## Consequences

Economy rules can change without touching orchestration, and provisioning can be tested alone.

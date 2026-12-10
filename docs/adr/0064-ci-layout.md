# 0064. CI layout: one job per check, on hosted runners

- Status: accepted
- Date: 2026-12-10

## Context

CI ran as three jobs (`check`, `e2e`, `crash`). From 2026-12-08 to 2026-12-10 they ran on self-hosted runners on the
boros Mac, and took its CPU from the card sessions they were testing, which made the tests slower and flaky in turn
(FIX-10, FIX-12, FIX-92, FIX-100, FIX-112, FIX-124, FIX-125, FIX-127 were all timeouts under load); on 2026-12-10 they
moved back to GitHub-hosted `ubuntu-latest` runners and the self-hosted runners were retired. The `check` job still ran
lint, typecheck, every unit test and the build one after another, so a pull request waited for the sum of them.

## Decision

The `CI` workflow runs each check as its own job, in parallel, each with its own check name, and on GitHub-hosted
runners by default:

| Job (check name) | Runs |
| --- | --- |
| `lint + typecheck` | `pnpm lint`, `pnpm typecheck`, `pnpm build` |
| `unit (shared, ui, supervisor, watchdog)` | `pnpm test:packages` (every package but the heart, plus `scripts/`) |
| `unit (heart)` | `pnpm test:heart-unit` (the heart without its integration suite), then the state restore test |
| `heart.test.ts (1/2)`, `(2/2)` | `pnpm test:heart --shard=N/2`: `src/heart.test.ts` and the modules split from it, `src/heart/*.test.ts`, in two halves by file |
| `e2e` | `pnpm test:e2e` |
| `crash` | `pnpm test:crash` |
| `CI passed` | needs every job above; succeeds only when all of them succeeded |

- `CI passed` is the one check branch protection requires: adding, renaming or splitting a job never touches the
  repository settings. It runs even when a job failed (`if: always()`), so a red job never leaves it pending.
- Every job runs on `ubuntu-latest`, never on the boros Mac (zero jobs there, so at most one at a time): its CPU belongs
  to the agents, macOS-only tools are stubbed in the tests, and the repository is public, so hosted minutes are
  unlimited and no workflow may use the `self-hosted` label (a fork's pull request would run on the Mac).
- The heart's integration suite is split from the rest of its tests along the module map (`src/heart.test.ts` and
  `src/heart/`): together they were the longest part of the old `check` job (868 s under load on the Mac, against
  407 s for the rest of the heart and 79 s for the other packages), so they also run in two shards.
- The heart's test timeouts and worker cap live in `apps/heart/vitest.config.ts`, so every split script gets them.
- `pnpm check` still runs every check in one command locally.

## Consequences

- A pull request's CI takes as long as its longest job, not the sum of all of them, and card sessions keep the Mac's
  CPU. Each failing check names itself, so boros's per-job CI record (HEART-29) and flaky detection see which suite
  failed without reading logs.
- Every job installs the dependencies on its own (with the pnpm cache): about a minute each, in parallel.
- Hosted runners depend on GitHub Actions. When jobs stop starting, boros opens a "CI did not run" incident (FIX-97)
  and the cards wait; there is no fallback onto the Mac.
- Branch protection must require `CI passed` instead of the old `check`, `e2e` and `crash` checks.

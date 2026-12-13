---
paths:
  - "apps/watchdog/**"
---

# Lessons learned: watchdog

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- apps/watchdog must not import heart code or runtime @boros/shared (it would bundle zod): use `import type` only; src/imports.test.ts enforces it (HEART-89)
- Tests that run `node apps/watchdog/scripts/bundle.mjs` take about 10 s on a loaded machine: give them an explicit 60_000 timeout (HEART-89)
- In apps/watchdog tests, simulated heart restarts must be more than 60 s apart (RESTART_SLACK_MS): a crash one minute after the previous start is not seen as a new process (HEART-90)
- In apps/watchdog, startRollback mkdirs the data folder and saveStatus mkdirs the watchdog folder: anything that must not write to a missing volume must skip both (HEART-173)
- apps/watchdog can use node:sqlite (imports.test.ts allows every node: import, and esbuild leaves it external in the bundle); bundle.test.ts still passes (HEART-91)
- apps/watchdog/src/rollback.test.ts builds HealthFacts literals: a new required HealthFacts field breaks its typecheck, so add new health fields as optional or ask for that file (HEART-181)
- apps/watchdog's imports.test.ts reads only the flat src/ folder: keep new watchdog modules directly in apps/watchdog/src, not in subfolders, or they escape the import check (HEART-92)

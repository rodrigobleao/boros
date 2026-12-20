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
- apps/watchdog's repair incident file is shared with the repair agent (repair.ts finish → restore.ts appendToIncident): the heart must not remove it while it is marked `repairing` (boros#982)
- A typecheck finding listing TS2307 'Cannot find module vitest' in every test file (apps/heart or apps/watchdog) is a half-installed worktree, not the card's code: run the clean reinstall and re-run typecheck before treating it as report_bug (boros#982)
- A watchdog card whose criteria say '(test)' but whose write scope lists only apps/watchdog/src/*.ts sources needs a scope request for its test files up front (boros#1501) (boros#1501)
- In the watchdog, any step after stopping the heart (launchctl bootout) must start it again on every path, including thrown errors: KeepAlive no longer brings back an unloaded job (HEART-181)

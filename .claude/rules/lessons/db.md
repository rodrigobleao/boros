---
paths:
  - "apps/heart/src/db/**"
---

# Lessons learned: db

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- Overlap tests for exclusive migration paths in concurrency.test.ts (FIX-108) rely on folder-wide overlap between different migration names: any narrowing of scopesOverlap must keep that for exclusive paths (FIX-150)
- If CI fails with 'table … already exists' after a rebase, compare apps/heart/src/db/migrations with origin/main: a merged card's migration may have been added again under a new number (FIX-174)
- A test fixture for a migration registry must keep the imports and the array well apart, as db/migrations.ts does: in a compact one git's union merge duplicates lines (FIX-182)
- Adding a migration file needs apps/heart/src/db/migrations.ts in scope too (the registry); scopeMatcher gives the registry no exemption, so a card scoped only to migrations/*-x.ts must ask for it up front with a scope request (HEART-80, HEART-107, HEART-108)
- To test a migration's backfill, open a Db file with { migrations: MIGRATIONS.filter((m) => m.version < N) }, insert the old rows, close it, then reopen with all migrations (HEART-163)
- Project lessons live in .claude/rules/lessons/<area>.md by area rules in the `lessons` setting; `node scripts/split-lessons.mjs check <old-file>` verifies a migration kept every lesson once (boros#997)

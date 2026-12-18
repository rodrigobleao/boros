---
paths:
  - "docs/**"
  - "brain/**"
---

# Lessons learned: docs

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- Chew instructions include brain/protocols/chew.md, so assert on a brief heading (`## …`) rather than a phrase the protocol may also contain (HEART-27)
- A card that changes anything under brain/ (a setting in brain/defaults.yaml, a default, a head or protocol rule) needs its fragment brain/changelog.d/<card>.md, which the reviewer rejects without: when the write scope lacks it (it names brain/CHANGELOG.md, or a `?` glob like brain/changelog.d/HEART-?1.md that cannot match the card's id), ask for brain/changelog.d/<card>.md with a scope request up front (HEART-50, HEART-148, FIX-246)
- ADR numbers are not renumbered at merge like migrations, and main takes numbers while a card runs (0065-0067, 0088, then 0089): even when the write scope names a number, run `git ls-tree --name-only origin/main docs/adr/` before numbering, after every rebase or merge of origin/main on a retry, and right before merge, and ask for the next free path with a scope request (HEART-36, HEART-102, HEART-110, FIX-138, boros#1069)
- On a retried card whose branch predates HEART-106, take main's runner.ts, migrations.ts and brain/CHANGELOG.md when merging and re-add the work as runner/* changes, a migrations/NNNN file and a brain/changelog.d fragment: never resolve those conflicts by keeping the old single-file side (HEART-29)
- A new board field or other native GitHub storage place goes beyond ADR 0037: ask for a docs/adr scope up front so the extending ADR ships with the card (HEART-149)
- A card that changes who narrows write scopes must update docs/architecture.md's scope-refresh paragraph (scheduler section) as well as docs/operations/settings.md (FIX-234)
- A card that moves where settings or defaults live must also update docs/architecture.md (Settings bullet, detector thresholds, the 'everything tunable' rule), not only docs/operations/settings.md (HEART-175)
- A card changing the spend alarm's pause must ask up front for brain/head.md and docs/operations/troubleshooting.md, which both describe what it holds (boros#1087)
- A card that adds a built-in scheduler mergeable or exclusive path (scheduler/concurrency.ts) must update every doc that lists what never blocks: docs/operations/settings.md (the scheduler.mergeablePaths bullet and the reservation paragraph) and docs/architecture.md's scheduler paragraph; grep docs for 'lockfiles' before reporting (boros#986)
- Card ids are issue references (repo#N) since ADR 0035: never derive an area with id.slice(0, id.indexOf('-')); use LEGACY_CARD_ID on the id or its alias (boros#1152)
- In a split piece, the docs list can name files the sibling list also claims (brain/head.md, brain/changelog.d/<card>.md): follow the sibling list and restore them to the merge base (boros#920)
- On a retried card whose branch still carries an older squash of a merged sibling, `git rebase origin/main` drops it as already applied; then re-check docs/adr numbers, since main may have taken the card's ADR number meanwhile (boros#1069)
- A card that changes what follows a stalled or attempt_cap stop must update docs/operations/agent-supervision.md too (its ladder paragraph and closing advice) (boros#1278)
- A change to a retention or disk setting must also update docs/operations/disk.md (the archive paragraph), not only docs/architecture.md (boros#1338)
- A setting's effective default comes from brain/defaults.yaml (store defaults), not the zod .default(): changing a default needs brain/defaults.yaml, brain/defaults.d/<section>.yaml and brain/changelog.d/<card>.md in scope, asked up front (boros#1379)

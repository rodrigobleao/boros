---
paths:
  - "docs/**"
  - "brain/**"
---

# Lessons learned: docs

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- Chew instructions include brain/protocols/chew.md, so assert on a brief heading (`## …`) rather than a phrase the protocol may also contain (HEART-27)
- A card that changes anything under brain/ (a setting's default in brain/defaults.d/ and brain/defaults.yaml, a head or protocol rule) needs its fragment brain/changelog.d/<card>.md, which the reviewer rejects without: when the write scope lacks it (it names brain/CHANGELOG.md, or a `?` glob like brain/changelog.d/HEART-?1.md that cannot match the card's id), ask for brain/changelog.d/<card>.md with a scope request up front (HEART-50, HEART-148, FIX-246)
- An ADR number on a branch is provisional: the merge renumbers a duplicate (ADR 0065), and a write scope names an ADR as `docs/adr/*-what.md`. Still run `git ls-tree --name-only origin/main docs/adr/` after every rebase or merge of origin/main, and before reporting a card that adds an ADR (its number can be taken while the card waits for a retry), and fix a duplicate number, updating every 'ADR NNNN' mention in code and docs, since `pnpm lint` fails on one (HEART-36, HEART-102, HEART-110, FIX-138, boros#1069, boros#1424)
- A new board field or other native GitHub storage place goes beyond ADR 0037: ask for a docs/adr scope up front so the extending ADR ships with the card (HEART-149)
- A card that changes who narrows write scopes must update docs/architecture.md's scope-refresh paragraph (scheduler section) as well as docs/operations/settings.md (FIX-234)
- A card that moves where settings or defaults live must also update docs/architecture.md (Settings bullet, detector thresholds, the 'everything tunable' rule), not only docs/operations/settings.md (HEART-175)
- A card changing the spend alarm's pause must ask up front for brain/head.md and docs/operations/troubleshooting.md, which both describe what it holds (boros#1087)
- A card that adds a built-in mergeable path in scheduler/concurrency.ts must update every doc that lists what never blocks: docs/operations/settings.md (the scheduler.mergeablePaths bullet and the reservation paragraph) and docs/architecture.md's scheduler paragraph; grep docs for 'lockfiles' before reporting. A built-in exclusive path is documented separately, in docs/operations/settings.md's exclusive-paths entry (boros#986)
- Card ids are issue references (repo#N) since ADR 0035: never derive an area with id.slice(0, id.indexOf('-')); use LEGACY_CARD_ID on the id or its alias (boros#1152)
- In a split piece, the docs list can name files the sibling list also claims (brain/head.md, brain/changelog.d/<card>.md): follow the sibling list and restore them to the merge base (boros#920)
- On a retried card whose branch still carries an older squash of a merged sibling, `git rebase origin/main` drops it as already applied (boros#1069)
- A card that changes what follows a stalled or attempt_cap stop must update docs/operations/agent-supervision.md too (its ladder paragraph and closing advice) (boros#1278)
- A change to a retention or disk setting must also update docs/operations/disk.md (the archive paragraph), not only docs/architecture.md (boros#1338)
- A setting's effective default is read from brain/defaults.d/<section>.yaml (assembled by settings/defaults-loader.ts; brain/defaults.yaml is only the fallback and stays mirrored until retired), not the zod .default(): changing a default edits both files, so the write scope must hold both (boros#1379)
- A change to the error budget policy (apps/heart/src/scheduler/budget-policy.ts) must also reword docs/operations/kill-switch-and-circuit-breakers.md and docs/module-map.md, which describe it: grep docs for the old wording and ask for them up front (boros#1399)
- A card changing a red main's hold must update docs/operations/a-red-main.md, which describes it (boros#1424)
- A card that renames or adds methods of a heart module must update that module's row in docs/module-map.md (method list and line count): the reviewer checks it (boros#1449)
- A card that builds one of boros's own agents (ADR 0087) must ship it off by default when its shadow mode or budget is in a sibling piece: the reviewer applies ADR 0087's gating and budget to every piece that can act (boros#793)
- A card that changes the dual first review must also update docs/operations/settings.md (the quality.dualReviewRisks paragraph): ask for it up front (boros#1533)
- Before renaming a heading in docs/operations/*.md, grep docs for its anchor (e.g. 'crash-and-restart.md#the-rescue-round' in docs/operations.md): the index links to section anchors (boros#1523)
- A card whose behaviour change makes docs/operations/settings.md untrue must have that file in its write scope or report it as a docs finding; editing it out of scope blocked boros#1533 (boros#1533)
- An accepted ADR cannot get a back-link line through a scope request (the judge refuses editing accepted ADRs): satisfy 'links both ways' from the new ADR and the principle instead of asking for the old ADR's path (docs/adr) (boros#1558)
- A card that changes the wave rule (scheduler/promotion.ts wavePromotions) must reword brain/head.md, docs/operations/settings.md, brain/skills/plan-cards/SKILL.md and the wavePromoteAt comment in brain/defaults.d/scheduler.yaml and brain/defaults.yaml: grep those files for the old wave wording and ask for those paths up front (boros#1558)
- In a docs sweep, when an item asks docs/operations/*.md to describe code that contradicts an accepted ADR (item 75 against ADR 0099), report the item as promoted with the code path and the ADR line instead of rewording the page: the reviewer rejects a page that contradicts the ADR, and no ADR is in a sweep's write scope (boros#1670)
- When a sweep item wraps a long line in docs/operations/*.md, reflow the whole paragraph with a script (textwrap at 119 columns) and check every changed line with awk 'length>120': a hand wrap left a 130-column line and a 56-column stub that came back as review findings (boros#1670)
- On a sweep card whose criteria were narrowed after a split, restore the docs of the dropped sweep items (e.g. docs/operations/a-red-main.md for sweep #90) to the merge base with `git checkout $(git merge-base HEAD origin/main) -- <file>` instead of answering review findings on them: each round found new problems in text no remaining criterion covers (boros#1670)
- When wrapping docs/operations/*.md with a script, protect inline code spans and links first (replace the spaces inside backticks with a placeholder before textwrap): a plain reflow split `unit (heart)` and `gh pr create` across lines (boros#1670)
- In docs/operations/a-red-main.md, keep the project-failure path (one re-run, then incident and FIX card), the infrastructure path (ci.infraReruns re-runs, then a hold, never a FIX card) and CI that never ran as separate bullets that each name their cause: a bullet starting 'If they fail again' right after the infrastructure bullet was read as the infrastructure re-run opening an incident and rejected in review (boros#1677)
- When renumbering a card's ADR after main took its number, replace the number only on lines absent from the merge base (main's files may already cite main's ADR with the same number, e.g. incidents.ts and architecture.md citing 0116) (boros#1703)

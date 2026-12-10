# 0065. ADR numbers are unique and final at merge

- Status: accepted
- Date: 2026-12-10

## Context

A card that records a decision adds `docs/adr/NNNN-what.md` with the next number free on its own base. Cards run at
once, so two of them took the same number and both merged: `docs/adr` held duplicates until pull request #588
renumbered them by hand. A number shared by two decisions makes every "ADR NNNN" mention ambiguous. Migrations had
the same problem and are numbered at merge ([0057](0057-migrations-numbered-at-merge.md)).

## Decision

An ADR number written in a card or on its branch is provisional; the merge assigns the final one.

- **Merging.** Inside the merge lock, right after the migrations are numbered and before the rebase, the heart looks
  at each numbered ADR the branch adds (`<dir>/adr/NNNN-what.md`, four digits or more). One whose number the default
  branch already holds takes the next number above every number in use in its folder, in the order the branch
  numbered them; one whose number is still free keeps it. The file is renamed, its title `# NNNN.` changed, and in
  every file the branch changed its links (`NNNN-what.md`, the link's text naming the number) and mentions
  (`ADR NNNN`) are rewritten; the branch is squashed into one commit. A folder left with a number taken twice after
  the rebase stops the merge as a conflict.
- **Lint.** `pnpm lint` runs `node scripts/adr-numbers.mjs check`, which fails when two files in `docs/adr` share a
  number, so the default branch never keeps a duplicate.
- **Planning.** The head and the planner treat an ADR number in a card as provisional and name an ADR in a write scope
  by its name (`docs/adr/*-what.md`).

## Consequences

- Cards that record decisions run in parallel and merge in any order without a duplicate number.
- References outside the branch's changed files are not rewritten; a new ADR has none.
- A card's text, its pull request and its decisions may name the provisional number; the merged file holds the final
  one.

# 0057. Migrations numbered at merge

- Status: accepted
- Date: 2026-12-09

## Context

Migrations are ordered by nature, so the scheduler treated every path under `migrations/` and every `migrations.*`
file as exclusive (FIX-87): two cards that each added a migration never ran at once, even when they shared nothing
else. Most such cards only append: a new file `migrations/NNNN-what.ts` and one line in the registry
`migrations.ts`. Their only real clash is the number, which each card takes from its own base before it knows what
the other will merge first.

## Decision

A migration's number is final when its card merges, not when it starts.

- **Scheduling.** When the repository's files are known, a scope that names a numbered migration that does not
  exist yet (`migrations/0020-what.ts`, or `migrations/*-what.ts`) or a registry next to a folder of numbered migrations never
  locks against another such scope (two new migrations of the same name still wait). A scope that names an existing
  migration, a wider pattern in the folder (`migrations/**`), a folder holding migrations, a
  `scheduler.exclusivePaths` glob, or a repository whose files cannot be listed stays exclusive as before.
- **Merging.** Inside the merge lock, before the rebase on the default branch, the heart renumbers the branch's new
  numbered migrations (`<dir>/migrations/NNNN-what.<ext>`, four digits or more and a dash) to follow the highest
  number of their folder on the default branch, consecutively, in the order the branch numbered them. It renames the
  files, their `version: N`, every reference the branch's files make to their stems, and the registry's import
  binding named after the number (`m20`), squashing the branch into one commit. The registry then merges with git's
  union driver (set in the repository's local `info/attributes`), which keeps both sides' appended lines. A rebase
  that still conflicts, or a folder left with a number taken twice, stops the merge as a conflict.
- **Registry.** `db/migrations.ts` sorts its list by version, so a merge that kept the lines in another order still
  applies them in order.

## Consequences

- Cards adding migrations run in parallel and merge in any order; the database sees consecutive versions in merge
  order, for fresh and existing databases alike.
- A card's migration may be merged under another number than its branch had: references outside the branch's own
  changed files are not rewritten (there are none for a new migration).
- The union driver only suits appends: a registry change that edits existing lines must come from a card that also
  names an existing migration, which is exclusive.
- Only the `NNNN-what` layout runs in parallel and is renumbered; other layouts (timestamped folders, Django's
  `NNNN_what.py`) stay exclusive as before.

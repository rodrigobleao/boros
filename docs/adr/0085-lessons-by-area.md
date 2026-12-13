# 0085. Project lessons live in one file per area

- Status: accepted
- Date: 2026-12-12
- Supersedes: [0046](0046-lessons-pull-request.md), its part on where lessons go (the single
  `.claude/rules/lessons.md`); the rest of 0046 (the store, when and how the lessons pull request runs, failures,
  restarts) still holds.

## Context

ADR 0046 appends every project lesson to `.claude/rules/lessons.md`. Claude Code loads that file in every session,
so by HEART-178 each agent of boros read about 460 lines, most of them about an area it was not working on (heart
tests, the UI, the watchdog). Claude Code can scope a rules file to paths (`paths:` frontmatter) and reads rules files
in subfolders of `.claude/rules/`, so lessons can load only where they apply.

## Decision

Lessons live in `.claude/rules/lessons/`: one file per area, `<area>.md`, whose `paths:` frontmatter makes Claude
Code load it only while an agent works on files under those paths, and a small `general.md` without frontmatter that
every session loads.

- **Area rules** are settings (`lessons` section, defaults in `brain/defaults.d/lessons.yaml`): per project, a list
  of areas, each with `paths` (its frontmatter, and paths a lesson may name) and `words`, plus `general` words. The
  lessons pull request scores each lesson against every area (2 for each path it names under the area's paths, 1 for
  each of its words; a tie goes to the first area); a lesson naming a general word (the toolchain, the sandbox), or
  matching no area, goes to `general.md`. A project without its own rules gets the default ones.
- **Writing:** the heart writes the lessons pull request (`LESSONS-N`, ADR 0046) into the area files. If the default
  branch still has the single file, the same pull request moves its lessons into the area files and deletes it. When
  the default branch moved while the card waited, the branch is written again on it with the layout it has then,
  never rebased, so a pull request opened before a change of layout never brings the single file back.
- **Consolidation** is per file: a file gets its own consolidation card (an ordinary `DOCS-N` card scoped to that file,
  which the user can audit like any other) once `consolidateAfter` lessons were added to it since its last one, or
  once it holds more than `maxLines` lessons; never while that file's consolidation card is open.
- **Migration:** HEART-178 moved the 460 lessons of the single file into the area files once
  (`node scripts/split-lessons.mjs migrate`). `node scripts/split-lessons.mjs check <old file>` proves every lesson is
  present exactly once; three lessons repeated a word or two apart were dropped, each listed with the line kept.
- **Agents** read an area file themselves when their work concerns an area without touching its paths (the fang,
  chew and judge protocols say so); the head of `general.md` says it too.

## Consequences

- A session loads the general file and the areas it works on instead of every lesson.
- A lesson about an area that no agent reads files of (a judge deciding a scope question, for example) is not
  loaded by itself; the protocols tell agents to open the area file.
- A wrongly placed lesson loads where it does not help: area rules are settings, so they can be tuned without a
  release, and a consolidation card can move lines.
- Files past `maxLines` right after the migration (heart tests, heart) get consolidation cards after the next lessons
  pull request merges.

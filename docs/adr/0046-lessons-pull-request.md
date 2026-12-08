# 0046. Project lessons reach a repository in a periodic pull request

- Status: accepted
- Date: 2026-12-08

## Context

The heart used to commit a card's project lessons to that card's branch. Every card then changed
`.claude/rules/lessons.md`, which is outside its write scope: the heart's own commit could block a retried card, and
the check needed to tell the heart's lines from the fang's. This record is written after the change (FIX-64).

## Decision

Card branches carry no lessons. The heart keeps them and proposes them together, in a pull request of their own
(`apps/heart/src/project/lessons.ts`).

- **Store:** a `lessons` table in `state.db`, one row per project, repository and normalised text, so a lesson waits
  only once.
- **When:** 10 lessons wait for a repository, or the oldest has waited a day, and the economy allows the project to
  start a card. One lessons pull request per repository at a time.
- **How:** the heart, without a fang, appends the lines the file does not hold yet, as a `LESSONS-N` card. Concurrent
  appends merge as a union. It merges like any card: review, approval where its risk needs one, green or no CI, merge
  queue. The review rejects only lines that are unsafe or contradict the project, not wording or overlap.
- **Failure:** a card that does not merge is cancelled, never left blocked, and the repository waits a day. A review
  that does not approve, or a cancelled card, counts against each lesson in the batch; the third time drops it.
  Conflicts, failed CI and errors do not count.
- **Restart:** an unfinished lessons card is cancelled, even one awaiting approval; its lessons are still waiting.

The file stays a standard Claude Code rules file, so projects do not depend on boros. General lessons still become
prey proposals.

## Consequences

- Card diffs stay inside their write scope, and lessons are reviewed on their own, once per batch.
- Agents see a lesson later: only after its pull request merges.
- Until then a lesson lives only in `state.db`; losing that file loses it from the queue.
- One refused line counts against the whole batch, so good lessons can be dropped with bad ones.
- Branches pushed before the change still hold the heart's lessons commits; the runner keeps the check that excuses
  them until no such branch is left.

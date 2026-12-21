# 0009. Effects run at least once, and only a verified commit enters the trunk

Status: accepted, phase 1. The numbered ask was added in phase 3.

## Context

boros must survive being killed at any moment. Between carrying out an effect and recording its result
there is always a gap: the process can die after the commit was made, or after the branch was rebased,
and before the event that says so is written.

A test that killed the process at every call to the outside world found the dangerous case. A process
died right after rebasing a stream. The next process found the branch already on top of the trunk and
moved the trunk to it. That commit had never passed the gates.

## Decision

- An effect stays pending until its report is recorded, in the same transaction that marks it done. If
  the process dies in between, the effect runs again.
- Therefore every operation of an adapter gives the same result when repeated. Sealing a step commits
  once, and integrating a stream merges once.
- A stream asks one thing of the outside world at a time and numbers what it asks. The effect carries
  the number and its report names it. The rules of the stream take a report only for the ask the
  stream is waiting on, so a report that arrives twice, or late, answers nothing.
- The effect that integrates a stream names the commit that passed the gates. The adapter moves the
  trunk only to that commit. If the branch is somewhere else, it answers `rebased` and the gates run
  again.
- One process at a time works in a data folder. It takes a lock, and a lock whose process is gone is
  taken over.

## Consequences

- Killing boros never loses work, never commits a step twice and never merges what was not verified.
- A report may be delivered more than once and in any order, which is what a runner on another machine
  will do. Until phase 3 a report was matched against the step and the attempt it spoke of. A property
  test then found a state that such a match could not tell from itself: a review that was put off and
  asked again. The same report was taken twice, and its cost counted twice.
- Adapters are harder to write: each operation needs a way to recognize that it already happened.
- Use cases are tested with the process dying before and after every call to the outside world, with
  fakes and again with real git and a real database. The entry point is also killed for real.
- A killed process may leave a child of its own still running for a moment, such as a command of a
  gate. Until runs get their own supervised process in phase 2, a restart should wait a moment.

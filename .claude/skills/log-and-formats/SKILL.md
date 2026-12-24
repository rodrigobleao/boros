---
name: log-and-formats
description: How to change a shape that leaves the code and must stay readable for ever in this repository - choosing between a new optional field and a new kind of event, command or effect, what an event holds (facts, not sentences), names that cannot be taken back, the kept log of one recorded line per shape and the reader where an old shape becomes today's, the reference file of the project file, and the smallest promise for the API. Use it whenever you add, rename, remove or change an event, a command, an effect, a field of one, a park reason, a key of the project or policy file, a route or answer of the API, or a file under a kept-log folder or a golden file, and before any rename that might reach a name written outside the code, even if the change seems internal.
---

# The log and the formats

The log of events is the source of truth, and the log of an installation is kept for ever: every shape of
event, command and effect that some boros wrote is read by every later boros. The same holds for what a person
writes (the project file, the policy file) and for what a client reads (the API). The checks refuse an edited
recorded line and a kind with none; what no program decides is the shape of the change. That is this skill.

## When it applies

Before you touch `packages/kernel/src/work/events.ts`, `commands.ts`, `effects.ts`, `ProjectConfigSchema`,
`PolicySchema`, the routes of `packages/api`, or a name that one of them holds.

## How to think about it

### Ask whether the new shape can be derived from the old

A new version of an event is one that can be computed from the old one with nothing but constants; if it
cannot, it is a new event. Within that test, as the planned work of `docs/design/log-and-formats.md` does:

- More detail about the same fact is an optional field, absent from every event already written: `cause` on
  `RunFailed`, `stopped` on `StreamResumed`, which an event without it folds by today's rule.
- A fact that changes what the stream does next is a new kind: a model that refuses the work becomes `RunRefused`,
  a new event that spends no attempt, and not `RunFailed` with a flag that every reader would have to remember.
- A field whose meaning changes is never the same field. A rename is a new field, read beside the old one.

`docs/design/log-and-formats.md` lists every field the current work adds, all optional; read it before you add one.

### Put the decided facts in the event, and write sentences where they are shown

An event holds what a later reading needs as data: the tier, the reason, the numbers, what was decided. The
kernel still writes English sentences into some events, and the facts behind them (what was spent and the
budget, the path that set a tier) are not there as data, so a screen or a report must parse prose to count.
Write the sentence at the edge (the command line, the API, the record of a change) from the facts.

### Search for the word before you name a field or a value

A name in an event is one-way once one event holds it. `refused` already means two things here (the model
refused the work; a check refused it), and `corrects` names two (the stream a request corrects; an earlier answer
of an interview). Search the kernel and `docs/glossary.md` for the word first, and pick one that is not taken.

### Mend the reader, never the line

When a change of a schema stops an old line from reading, the old shape becomes today's in
`packages/kernel/src/work/stored.ts`: a pure function from `unknown` to `unknown`, run on every read before the
schema, which does no I/O. Record the new shape in a new file beside the old one. A tolerance that already lives
in a schema, such as a default for a field older events lack, stays there and gets its recorded line.

### Write a recorded line as a made-up fact

A line under `packages/kernel/src/testing/kept-log` holds the types, fields, numbers, routes and reasons as boros
writes them, and nothing of a real machine: no path, no address of mail, no name; ids are made up and texts are
plain sentences. Name it for what it shows (`events/RunFailed.with-a-cause.json` (example)). A whole stream under
`streams/` is worth adding when it reaches shapes no stream there reaches.

### Keep the internal shape inside, and promise the smallest view

The events of a stream and the feed of the API answer the kernel's events as they are, so any change of any of
them is a change of the API. `docs/design/api.md` gives the API a view of a stream and of an event that the application owns, and the
raw event only on request. When you add something a client reads, add it to the view, not a field of the log.

### A file a person writes changes only together with its reference file

`packages/application/src/project.golden.json` is the shape of the project file as a person writes it. A key that
is renamed or removed breaks files people already wrote, which a later boros must still read; a new key is
optional or has a default, since an older file does not have it. A change that is meant writes the new document
into the reference file in the same change, where the reviewer reads it.

### Names that reach outside the code stay as they are

The types of events and commands, the kinds of effects, the park reasons, the fields of the API and of the project
file, the `type` of a problem (`urn:boros:problem:...`), the commands and flags of the command line. A rename of
code never reaches them unless the change says so.

## What the checks hold

- A recorded line of the kept log edited, moved or removed, against the trunk or the patch of the stream:
  `boros/kept-log`. Its fix: put the file back and mend the reader.
- A kind of event, command or effect with no recorded line: `boros/kept-log`, and the test "holds a recorded line
  of every kind of event, command and effect" of `packages/kernel/src/work/kept-log.test.ts`.
- A schema that no longer reads a recorded line, or loses one of its fields (a required field, a rename): the same
  file, "reads every recorded event, envelope and body, as the kind its name says, with none of its fields lost";
  a kept stream that no longer ends in its status: "replays every whole stream, one stream in order, to the status
  it ended in".
- A recorded line that holds a path of a machine or an address of mail: "holds no path of a machine and no address
  of mail".
- An event or an effect that would be written and not read again: `packages/application/src/not-recorded.test.ts`
  and `packages/kernel/src/work/limits.test.ts`.
- A project file whose written shape changed: `packages/application/src/project.golden.test.ts`, whose failure
  prints the new document.
- A change that takes a line from a file under a folder named `kept-log` counts as a change of a test, and is
  raised to the tier that is reviewed: `packages/kernel/src/work/risk.ts`.

Not held by any program: that a new field gets its own recorded line, field or new event, what an event holds,
the policy file and the answers of the API (their reference files are planned), and the names of the command line.
The reviewer reads those.

Before you hand over, run `pnpm lint` and `pnpm rules`, then `pnpm typecheck` and
`pnpm exec vitest run packages/kernel/src/work/kept-log.test.ts`.

## When the work is refused

`boros/kept-log` names the file: put it back as it was, mend `stored.ts`, and record the new shape in a new file.
A kind with no line: add the file its message names. A failing reading of the kept log names the file and the
field: make the field optional, or turn the old shape into the new one in the reader. A failing golden test of a
change that is meant: write the document it prints into the reference file, then `pnpm format`.

## What this skill does not cover

- How a union or a schema is shaped: `.claude/skills/types-and-schemas/SKILL.md`.
- The tables of the store and their changes: `.claude/skills/durability/SKILL.md`.
- What `decide` and `evolve` may read: `.claude/skills/architecture/SKILL.md`.

## Sources

- "You cannot change the past", "a new version must be convertible from the old version, if not it is a new
  event", "never rename a field silently", the tolerant reader, and the pure upcaster that runs on every read:
  citypaul's `event-sourcing`, its `event-versioning.md`, read whole, after Greg Young.
- Facts in the event and internal events kept private: citypaul's `event-sourcing`, through the analysis of
  architecture, which also proposed the kept log, the reader and its check that this repository now has.
- Shapes that leave the code pinned before a sweep reaches them: the analysis of lint and guards.
- The examples: `docs/design/log-and-formats.md`, `docs/design/api.md`, record 0002, and the lesson of the version
  before that a new setting without a default broke older files.
- The form: `.claude/skills/names-not-comments/SKILL.md` and Anthropic's `skill-creator`, read whole.

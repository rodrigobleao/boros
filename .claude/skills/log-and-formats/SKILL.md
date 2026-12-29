---
name: log-and-formats
description: How to change a shape that must stay readable for ever - an event, a command, an effect, a table of the store, a key of the project file. Use it before you add, rename or remove one, or touch the kept log.
---
# The log and the formats

## In short

- Every log an installation wrote is read by every later boros. More detail about the same fact is an
  optional field, absent from old events. A fact that changes what the stream does next is a new kind:
  `RunRefused`, not `RunFailed` with a flag. A field whose meaning changes is a new field.
- Never edit, move or remove a file under `packages/kernel/src/testing/kept-log`. Mend the reader in
  `packages/kernel/src/state/stored.ts`, and record the new shape in a new file.
- An event holds facts as data: the tier, the numbers, what was decided. A sentence is written where it is
  shown, from those facts.
- Search the kernel and `docs/glossary.md` before you name a field: `refused` and `corrects` already mean
  two things each.
- `docs/design/log-and-formats.md` lists every field the planned work adds: read it first.
- A table of the store changes only by a constant appended to `MIGRATIONS`, never by editing one that was
  released.
- A new key of the project file is optional; `project.golden.json` changes in the same change.

## How to think about it

The log of events is the source of truth, and the log of an installation is kept for ever. The same holds
for what a person writes (the project file, the policy file), for the tables of the store, and for what a
client reads (the API). The checks refuse an edited recorded line and a kind with none; what no program
decides is the shape of the change.

### Ask whether the new shape can be derived from the old

A new version of an event can be computed from the old one with nothing but constants; if it cannot, it is a
new event. Within that test, as the planned work does: more detail is an optional field (`cause` on
`RunFailed`, `stopped` on `StreamResumed`, which an event without it folds by today's rule); a fact that
changes what happens next is a new kind; a rename is a new field, read beside the old one.

### Put the decided facts in the event

The kernel still writes English sentences into some events, and the facts behind them (what was spent and
the budget, the path that set a tier) are not there as data, so a screen or a report must parse prose to
count. Write the sentence at the edge: the command line, the API, the record of a change.

### Mend the reader, never the line

When a change of a schema stops an old line from reading, the old shape becomes today's in `stored.ts`: a
pure function from `unknown` to `unknown`, run on every read before the schema, with no I/O. A tolerance
that already lives in a schema, such as a default for a field older events lack, stays there and gets its
recorded line.

### Write a recorded line as a made-up fact

A line under `kept-log` holds the types, fields, numbers, routes and reasons as boros writes them, and
nothing of a real machine: no path, no address of mail, no name; ids are made up and texts are plain
sentences. Name it for what it shows: `events/RunFailed.with-a-cause.json` (example). A whole stream under
`streams/` is worth adding when it reaches shapes no stream there reaches.

### The tables of the store change forward, and under the lock

A change of the tables is one constant appended to `MIGRATIONS` in
`packages/adapters/store-sqlite/src/schema.ts`; each change and its version are recorded together; a file
that holds work is copied before its tables change. A released change is never edited, since an
installation that ran it cannot run another under its number. Only the boros that holds the lock of the data
folder brings the tables up to date: `docs/design/store.md` moves the call to the two commands that take the
lock, so write new code that way. A row that cannot be read stops its own stream and nothing else.

### A file a person writes changes only with its reference file

`packages/application/src/project/tests/project.golden.json` is the project file as a person writes it. A key
renamed or removed breaks files people already wrote; a new key is optional or has a default. The version before this
one broke older files with a new setting that had no default. A change that is meant writes the new
document into the reference file in the same change, where the reviewer reads it.

### Keep the internal shape inside

The events of a stream and the feed of the API answer the kernel's events as they are, so any change of them
is a change of the API. `docs/design/api.md` gives the API a view that the application owns, and the raw event
only on request. When a client needs something, add it to the view, not a field of the log.

### Names that reach outside the code stay as they are

The types of events and commands, the kinds of effects, the park reasons, the fields of the API and of the
project file, the `type` of a problem (`urn:boros:problem:...`), the commands and flags of the command line.

### Where this comes from

"You cannot change the past", "a new version must be convertible from the old one, or it is a new event",
"never rename a field silently", the tolerant reader and the pure upcaster run on every read: a published
`event-sourcing` skill and its `event-versioning.md`. Facts in the event and internal events kept private:
the same skill, through the analysis of architecture, which also proposed the kept log and its check. The
examples: record 0002, `docs/design/log-and-formats.md`, `docs/design/store.md`, `docs/design/api.md`.

## What the checks hold

- A recorded line of the kept log edited, moved or removed: `boros/kept-log`.
- A kind of event, command or effect with no recorded line: `boros/kept-log`, and "holds a recorded line of
  every kind of event, command and effect" in `packages/kernel/src/scenarios/kept-log.test.ts`.
- A schema that no longer reads a recorded line, or loses one of its fields: "reads every recorded event,
  envelope and body, as the kind its name says, with none of its fields lost", in the same file.
- A kept stream that no longer ends in its status: "replays every whole stream, one stream in order, to the
  status it ended in".
- A recorded line that holds a path of a machine or an address of mail: "holds no path of a machine and no
  address of mail".
- An event or effect written that would not read again:
  `packages/application/src/scenarios/not-recorded.test.ts`.
- A database of an older version that loses something when brought up to date, or keeps no copy:
  `packages/adapters/store-sqlite/src/tests/sqlite-migrations.test.ts`.
- A project file whose written shape changed:
  `packages/application/src/project/tests/project.golden.test.ts`.
- A change that takes a line from a `kept-log` folder is raised to the reviewed tier:
  `packages/kernel/src/plan/risk.ts`.

Not held by any program: whether a new field should be a new event, what an event holds, that a released
migration stays as it was, the policy file and the answers of the API (their reference files are planned).
The reviewer reads those.

---
name: interfaces
description: How to change what boros shows a client or a person - the HTTP API and the command line. Use it when you add or change a route, an answer, a problem, a command, a flag, or what a command prints.
---
# The API and the command line

## In short

- The API answers the application's view of a stream (`docs/design/api.md`), not the kernel's events.
  What a client needs goes into the view, never into a field of an event.
- A route, a field of an answer, the `type` of a problem (`urn:boros:problem:...`), a command and a flag
  are held by clients and scripts: a refactor never renames one.
- A refusal is data: a problem of its own kind, with the reason and the field that was wrong, never a
  sentence a client must parse.
- A handler calls the front of the application, never a port. Only
  `packages/cli/src/commands/compose.ts` wires adapters.
- A state is a word, never a mark: `doctor` still prints `--` for absent (`packages/cli/src/commands/doctor.ts`),
  which a screen reader says as nothing.
- A usage error is one line, `boros: <the word>: <what is wrong>`, not the whole usage.
- A command that reads gets `--json`, printing the value the front answers, the same the API answers.
- Print text from an issue, a gate or an agent through `harmless` (`packages/cli/src/history/history.ts`), so
  that it cannot command a terminal.

## How to think about it

Two kinds of reader depend on these packages and on nothing else of boros: a program (a script, the screen
to come) and a person, who may hear the output rather than see it. A program needs names that never move and
answers it does not have to parse; a person needs one line that says what happened and what to do.

### The API promises a view, and the log stays free to change

Today the events of a stream and the feed answer the kernel's events as they are, so every change of an event
is a change of the API. `docs/design/api.md` moves the view of a stream into the application (`view.ts`,
`words.ts`), answers an event as `{ stream, sequence, type, at, said }`, and gives the raw event only on
`?raw=true`. The document of the API is made from the list of routes (`packages/api/src/openapi.ts`), and each
route is to be held by a reference file. Write new code the way the note says.

### A refusal names its reason

The kinds `order-refused`, `name-taken`, `cursor-after-end` and `key-reused` take the place of `conflict`;
`unreadable-request` carries one `{ field, message }` for each wrong field. The words for a refusal and for a
park reason are a record over the kernel's union, so a new reason does not compile without its words.

### One entry for each command

`docs/design/command-line.md` gives each command one entry (its name, its usage, one strict schema of its
arguments, whether it only reads) in the file of what it does, and leaves `main.ts` a table. A flag a command
does not take is refused. `--json` keeps an instant, a duration and an amount as the numbers they are, and a
reason as its identifier; the plain output says a date to the minute in local time and a duration in its two
largest parts.

### Plain text, by construction

No file writes a colour, moves the cursor or draws a spinner, so a pipe and `NO_COLOR` are honoured because
there is nothing to turn off. Keep it so. Results go to the standard output and errors to the error output.
What a person must do next is in the line that tells them something is wrong.

### For the review of a change here

A finding is a name that a client holds and the change renamed; a field of an event that the change made
visible to a client; a refusal a client can only tell apart by its words; a command that reads and has no
`--json`; a line that says a state by a mark alone.

### Where this comes from

The command line read for a person who cannot see the screen or who pipes it to a program, and the API read
for a screen to be built on: the analysis of interface and operation, and the second look at the command line
of this code. "A state is a word, never a colour or an icon alone" and "an error says what happened and what
to do next": the guidelines for interfaces that analysis drew from published accessibility skills.

## What the checks hold

- What the document of the API says of each route and its problems: `packages/api/src/tests/openapi.test.ts`.
- A problem of the wrong shape: `packages/api/src/tests/problems.test.ts`.
- The API importing an adapter, or a package outside its layer: `boros/package-edge`.
- The lines of a status and of the history: `packages/cli/src/commands/tests/status.test.ts`,
  `packages/cli/src/history/tests/history.test.ts`.
- Terminal sequences taken out of what the history prints: `packages/cli/src/history/tests/history.test.ts`;
  nothing holds the other commands yet.

Not held by any program yet: `--json` on every command that reads (a test over the table of commands is
planned), the one-line usage error, and that output stays plain. The reviewer reads those.

# Each command of the command line has one entry, and what boros prints can be read aloud

This group gives every command one schema and one place, so that a wrong word is named in one line and a new flag is added in one file.
When all of it is in, the entry file is a table of commands, every command that reads has `--json`, and dates, durations and money are printed in a form a person can say.
No command does something else than it does today, but for the points this note names.

## The work

In the order a release by readiness reaches them.

- In the trunk already: `authorize --commit` takes the short id (`authorize-short-id`, `#1848`, at `2d789064`), the history says who gave an order (`history-says-who`, `#1857`, at `cfcd4eec`), and the scenarios wait for what they need (`#2066`, at `4c9806a6`).
- `#2056` an order given on the command line is carried out at once. T2. After nothing.
- `#2057` the data folder is private, a backup's list names no path, the service file takes a fixed list of flags. T2. After nothing.
- `#2065` a catch answers "it is not there" only for absence. T2. After nothing.
- `#2048` one schema and one entry for each command. T2. After `#2047` and `#1942`. **Pivot of `packages/cli/src/main.ts`.**
- `#2062` dates, durations, an absent part, money at list prices. T2. After `#1943`.
- `#2058` the files of an installation are read in one way. T2. After `#2048` and `#2057`.
- `#2059` a request sent twice is taken once. T2. After `#2048`.
- `#2060` every command that reads has `--json`. T2. After `#2048`.
- `#2061` `boros run` writes one line when a stream ends. T2. After `#2048`.
- `#2063` `boros status` is laid out from the application's view, what is under way first. T2. After `#1960`, the first part of `#1828`, `#2062` and `#2048`. **It opens the lines of `packages/cli/src/commands/commands.ts` that print a status, once.**
- `#2064` `boros stop` leaves a record. T2. After the first unit that builds the table of what is of no stream (`docs/design/log-and-formats.md`), and after `#2067`.

## The shape when it is done

A file named without a folder is in `packages/cli/src/` or one of its folders.

The entry of a command:

- A command has one entry: its name, its lines of the usage, one strict schema of the argument and the options it takes, whether it only reads, whether it may start an installation, and the function that carries it out.
- An entry lives in the file that holds what its command does, as `backup.ts`, `stop.ts` and `doctor.ts` do today, and not in `main.ts`.
- When that file would pass its limit, the entry gets a file of its own beside it.
- `main.ts` holds the table of entries, the one parse of the arguments, the one place that prints a usage error, and the exit status.
- The two sets of command names in `installed.ts` become fields of the entries.
- The usage is made from the entries in the order of the table; the part about the project file stays one text in `constants.ts`.
- After the pivot, a unit that adds a flag edits one entry, and edits `main.ts` only to add a command to the table.

What a person is told:

- A usage error is one line on the error output, `boros: <the word>: <what is wrong with it>`, and ends with 2; `report-days.ts:15` already prints that form.
- The word is the command, the argument or the option as it was typed.
- `boros help` and `--help` print the whole usage on the standard output and end with 0.
- `boros` with no command prints the whole usage as today, because `doctor-files.ts:29` sends a person there.
- An option that a command does not take is refused; today it is ignored.
- The exit statuses are 0, 1 and 2 as in `constants.ts:24`; 3 and 4 are taken by `#2072`, which the note `operation` describes.

What a program is told:

- `--json` prints one line: the value that the front of the application answers for that reading, the same that the API answers.
- So `history --json` prints event views and `status --json` prints the views of the streams, never an event in the log's own shape.
- The commands that read are `status`, `report`, `summary`, `history`, `issues`, `quota` and `doctor`; a test over the table refuses one without the flag.
- Under `--json` an instant, a duration and an amount stay the numbers they are, and a reason stays its identifier.

The forms, in `packages/cli/src/shared/format.ts`:

- A date is local and to the minute, `2026-12-24 03:38`; the printer is handed the zone, so a test names one.
- A duration shows its two largest parts: `42s`, `7m 12s`, `7h 23m`, `2d 4h`.
- A part of the look that the installation does not ask for is marked `absent`, where `doctor.ts:7` prints two dashes.
- An amount of money is followed by `at list prices` the first time a command prints one, and by nothing after that.

The rest:

- `readFiles` (`doctor-files.ts:114`) is the one reader of a project file and a policy file; `projectFrom` (`main.ts:249`) and the reading inside `problemWith` (`service.ts:161`) go, and its check of a relative path stays.
- A wrong file is printed as `<file>: <field>: <what is wrong>`, by a command as by the look.
- `boros submit` takes `--key <text>`, and without it the key is a digest of the request file; it reaches the front as `Once` (`packages/application/src/service/front.ts:66`), as the key of the API does.
- The line that `boros run` writes when a stream ends is the line that `boros status` prints for that stream, on the error output.
- `boros status` lists what is under way, then what ended inside the days that the summary reads by default, and takes `--all` for the rest.
- A stop is one record of the installation: when, how many runs and gates it ended, whether a boros was working.
- The report says the stops of its window as a number of its own, beside the times the owner stepped in and not among them.

## Decided

| The point                         | What is taken                                                                                                              | Why                                                                                                                                                                             | It rests on, under `packages/`                          | To change later                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------- |
| What a stop records               | One row of the installation, in the table of what is of no stream (`docs/design/log-and-formats.md`); no event of a stream | A new kind of event stays in every log for ever; a stop is of a data folder and of no stream, and to a stream it is the same as a death of boros, which the log does not record | `cli/src/installation/stop.ts:43`; decision record 0002 | The row: cheap. An event: one-way |
| How a stop is counted             | Apart from the times the owner stepped in                                                                                  | A stream that a stop interrupts goes on by itself; counted there, a restart would look like work that needed the owner                                                          | `application/src/reports/report.ts:133` and `:219`      | Cheap                             |
| What `--json` prints              | The view of the application, as the API                                                                                    | One contract with programs; the events stay free to change                                                                                                                      | The owner's decision that the API publishes a view      | Costly once scripts read it       |
| An option a command does not take | Refused                                                                                                                    | A strict schema is what names the wrong word                                                                                                                                    | `cli/src/main.ts:69`                                    | Costly once scripts lean on it    |
| Where an entry lives              | Beside what the command does                                                                                               | Twelve units edit `main.ts`, which is ten lines under its limit; with the entries elsewhere they stop meeting there                                                             | `cli/src/main.ts`, 290 lines                            | Cheap                             |
| `boros` with no command           | The whole usage, as today                                                                                                  | Advice of the look sends a person there                                                                                                                                         | `cli/src/installation/doctor-files.ts:29`               | Cheap                             |
| The form of a date                | Local, to the minute, no zone printed                                                                                      | It is read by one owner on one machine                                                                                                                                          | Judgment                                                | Cheap                             |
| The form of a duration            | Two largest parts                                                                                                          | `443m 12s` is not said aloud                                                                                                                                                    | `cli/src/shared/format.ts:37`                           | Cheap                             |

## What each unit leaves alone

- `#2048` changes what a usage error prints and refuses an option a command does not take; it changes nothing else a command does.
- `#2048` leaves `commit.ts` and `init.ts` as they are, and folds `report-days.ts` into the schemas.
- `#2048` adds no flag: `--json`, `--key`, `--all` and `--check` come with their units.
- `#2062` changes no value under `--json`, and no sentence of the application.
- `#2063` reads no `StreamState`: it lays out the view, and removes the last `default` arm of `commands.ts`.
- `#2060` adds no reading to the application: it prints what the front already answers.
- `#2064` adds no event and no command to the kernel.
- `#2058` leaves the parts of the look alone: they belong to the note `operation`.
- The sentences for a refusal and for a parked stream are `#2049`'s, in the note `api`.
- The one function that makes text plain is `#1942`'s, in the note `exits`.
- `--check` and the two new exit statuses are `#2072`'s, in the note `operation`.

## Out

- Colour, a cursor that moves, a spinner: the command line has none and gains none.
- A raw form of `boros history`.
- Words in another language than English.

## Not settled

- **The tier of `#2064`.**
  Its issue expects T2: a new kind of the table of what is of no stream changes the store adapter and its contract suite, which are T2 since the line of 2026-12-24, and only a new table, a change of the tables, waits for the owner.
  That table is not in the trunk as this note is written.
  Meanwhile the unit waits for it, and nothing but the sweep of the command line waits for the unit.
- **Which file takes each entry.**
  `history.ts` has 284 lines until `#1943` moves its sentences, and `commands.ts` holds seven commands.
  The pivot decides each place by the rule above.

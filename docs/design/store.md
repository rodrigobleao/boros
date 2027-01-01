# The store waits for the disk, changes its tables only under the lock, and lists streams without reading the log

This group works on the SQLite adapter of the store, `packages/adapters/store-sqlite`.
When all of it is in, a commit is on the drive before boros answers, only the boros that works changes the tables, and a row that cannot be read stops its own stream and nothing else.
The listings read no event, and `boros doctor` says, before a new version serves, whether every stream still reads.

## The work

In the order a release by readiness reaches them.

- `#1902` this note. T0, by hand.
- `#2006` three small fixes of `sqlite-store.ts`, in three steps: a pending effect row that cannot be read, the wait for the disk, the tables change only under the lock. T2. After nothing.
- `#2008` `boros doctor` replays every stream. T2. After the kept log (`#1921`) and `#2007`.
- `#2009` one use case says again whether each stream is open. T2. After `#2008`.
- `#2010` the values of a statement are named, and one schema is declared once. T3. After the net of the adapter (`#1980`) and `#2006`. **First pivot of `sqlite-store.ts`.**
- `#1981` one call records a command, its events and its effects. It belongs to the note `use-cases`, and is the second pivot of the same file.
- `#2011` the project of a stream is kept with the stream, and a completed effect is emptied. T3. After `#2010`, `#1921` and `#1981`. **Last pivot of `sqlite-store.ts`.**
- `#2019` the store answers how far a reading went. T2. After `#2011` and `#2018`.
- `#1843` a restore brings back what boros keeps beside the branches. T3. As its issue says, in no order with the others.

## The shape when it is done

Opening a database:

- Building `SqliteStore` no longer changes the tables of a database that holds work: the call in its constructor goes.
- `bringTablesUpToDate` (`packages/adapters/store-sqlite/src/tables-up-to-date.ts`) is called by whoever holds the lock of the data folder, after taking it: `packages/cli/src/commands/commands.ts:89` and `packages/cli/src/service/serve.ts:103`.
- A rehearsal brings its own scratch copy up to date (`packages/cli/src/backups/backup.ts:71` and `:158`): no boros works on a copy.
- A store that is behind refuses every use with one sentence, and reads nothing: `This database is at version N and this boros knows version M: restart the service, and the boros that works brings it up to date after copying it. Nothing was read and nothing was changed.`
- A file with no table yet is made at once by the command that starts an installation, as today: no boros runs on a file that was not there.
- The port `WorkStore` does not change for this: the command line builds the adapter and takes the lock, so it asks the adapter.
- The store is built in four places, `packages/cli/src/commands/compose.ts:98` and `packages/cli/src/backups/backup.ts:71`, `:105`, `:158`: the rule holds at each.

The tables:

- A change of the tables is one constant of `schema.ts`, appended to `MIGRATIONS` when its unit enters; no code and no test names the number of a new one.
- `#2011` appends two: the first gives `streams` the organization and the project of each stream, filled from its first event, with the index its listings need, and drops the indexes that no statement uses.
- The second empties the body of every effect that is done, and from then on `completeEffect` empties it; the row and its id stay, so an effect is still never recorded twice.
- `streams()` and `streamsOf()` (`sqlite-store.ts:117-132`) read `streams` and no event.
- A statement whose plan a test asks SQLite for is a named constant beside the change that made its index, as `OPEN_STREAMS` is (`open-streams.ts:45`).
- Values are bound by the named parameters of `node:sqlite`, each named as its column.
- `VersionRowSchema` is declared in `schema.ts`; `tables-up-to-date.ts` and `checkup.ts:8` import it.

Rows that cannot be read:

- A pending effect row is left out when any part of it cannot be read: its body, its id, its stream, its origin or the instant of its next try.
  Only a silence of the forge that cannot be read leaves its effect in, as having none, since the next failed read records it anew.
- `eventsAfter` (`packages/application/src/ports.ts:141`) answers `{ events, reached }`: `reached` is the cursor of the last row it read, readable or not, and `after` when it read none.
- The feed goes on from `reached` (`packages/api/src/feed.ts:150`).

The look:

- The replay opens the database so that nothing is written, as `versionAt` does (`checkup.ts:28`), and reads rows through the reader the store uses.
- What a history says is asked of `logOf` (`packages/application/src/log/log.ts:77`) and `isOpen` (`packages/kernel/src/scheduling/open.ts:5`); no SQL says that rule again.
- The findings are `wrong` for a stream whose log does not read, by its name, and `warn` for a stream whose mark differs from its history.
- The boros that works says every mark again once, when it starts, with `setOpen` (`ports.ts:107`); the look names what that would change and writes nothing.

## Decided

| The point                          | What is taken                                                                                                       | Why                                                                                                                                                  | It rests on                                                                                                                   | To change later                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Emptying the effects that are done | A change of the tables of its own, after the one for the listings                                                   | It throws data away and the other only adds what the log says; apart, each has one test, and the second can be taken out of the unit and asked alone | `schema.ts:125-127`; record 0016: the file is copied first                                                                    | One-way: a change that was released is never edited, and an emptied body comes back only from the copy |
| The number of a change             | Its place in `MIGRATIONS` when it enters                                                                            | Units of several notes append one; a number written ahead would clash                                                                                | `schema.ts:129-140`; the tests name `SCHEMA_VERSION`, not a number                                                            | One-way once an installation ran it                                                                    |
| How far a reading went             | The port answers it with the events                                                                                 | The store alone knows which rows it skipped; the feed cannot move its cursor past rows it was never given                                            | `sqlite-store.ts:134-144`; `feed.ts:150`                                                                                      | Costly: the port, its suite, the fake, the adapter and the feed                                        |
| Who changes the tables             | The process that holds the lock, by a call of the command line                                                      | Every command builds the store, and only two take the lock                                                                                           | `compose.ts:98`; `commands.ts:89`; `serve.ts:103`                                                                             | Cheap                                                                                                  |
| A store that is behind             | Every use is refused, a backup too                                                                                  | One rule; the boros that works copies the file before it changes it                                                                                  | `sqlite-store.ts:195-198`                                                                                                     | Cheap                                                                                                  |
| A pending row that cannot be read  | Left out, whichever part is wrong                                                                                   | Thrown, one row would stop the work of every stream                                                                                                  | `ports.ts:114-118`; the map, "Keeping the work"                                                                               | Cheap                                                                                                  |
| The wait for the disk              | `fullfsync` and `checkpoint_fullfsync` are on                                                                       | The owner decided to pay it: a request that was answered is not lost to a power cut                                                                  | Measured: 0.11 ms a commit before, 3.9 ms after, 300 commits in each of four modes; about 2 s a day at 825 commands in 39.6 h | Cheap                                                                                                  |
| Where that cost is written         | One line of `docs/measurements.md`; the reason line above the two settings is held by the test that reads them back | A test holds that the settings are on, not what they cost                                                                                            | The form `tools/verify/src/names/why-lines.ts` takes                                                                          | Cheap                                                                                                  |
| The three small fixes              | One unit, in the order row, disk, tables                                                                            | Three ordered edits to one file                                                                                                                      | Judgment                                                                                                                      | Cheap                                                                                                  |
| When a mark is said again          | By the boros that works, when it starts                                                                             | A stream wrongly taken for ended never moves, and nobody is there to run a command                                                                   | `ports.ts:95-98`                                                                                                              | Cheap                                                                                                  |

## What each unit leaves alone

- What the port promises is tested in `describeWorkStore`, which the fake passes too.
- A test of the adapter opens the database itself only for what no port can show: an older database, a row written past the store, the plan of a statement.
- `#2006` adds no method to the port and changes no statement beyond its three matters.
- `#2008` writes nothing, in the database or beside it, and adds no SQL that reads the body of an event.
- `#2009` changes no file of the adapter.
- `#2010` changes no statement's meaning and no table: its tests pass unchanged.
- `#2011` leaves `events_of_project_in_order`, `open_streams` and `pending_effects`: statements read them.
- `#2019` starts with the test that shows the defect; it changes nothing else the port answers.
- `#1843` leaves the opening of a store in `backup.ts` to `#2006`.
- Where the reader between a stored row and its schema lives is said by the note `log-and-formats`; until then it is `eventIn` and `pendingIn` (`rows.ts:49-87`).

## Out

- A store on another machine: record 0016 says what is kept and where.
- What a card needs kept with the stream (`#1828`): later, and only if the screen asks.
- The row of a boros that starts (`#1924`) and the home of an answer (`#2108`): each appends its own change, and its note says what it holds.
- One reader for every place that reads a log.

## Not settled

- **Whether the feed is held at all** (`#2019`).
  It follows from the lines read; nobody saw it happen.
  The unit writes the test first: if it passes on the trunk, the unit ends there and no port changes.
- **Which indexes no statement uses.**
  Three were named from the plans of one real database: `events_of_organization`, `events_of_project`, `commands_of_organization`.
  `#2011` asks SQLite for the plan of every statement of the adapter, and drops only an index that no plan names.
- **`sqlite-store.ts` has 248 lines by a plain count**, since the trunk moved the row schemas and their readers to `rows.ts`, beside it.
  That was the move this note held ready for a unit that met the limit before `#2010`; no unit has to make it now.
- **Whether `#2006` stays one unit of three steps.**
  The plan keeps a chain for ordered edits of one file that waits for the owner, and since the line of 2026-12-24 `sqlite-store.ts` does not; meanwhile it stays one unit, which now costs no word of the owner, and cutting it in three is the owner's.
- **Line numbers.**
  This note was read against the trunk at `2e09f680`, and its lines were checked again at `1601ecd2`; a line named here may have moved since.

# An old log always reads, and a new one says what a stream ran under

This group holds the events, commands and effects of the kernel to every shape an older program wrote, adds to the log what it lacks to say under which conditions a stream ran, and pins the files that a person writes.
When all of it is in, a test of the kernel replays a kept log and fails when a field is renamed or a type is dropped, every field that a unit adds to an event is in one list, and the project file and the policy file change only together with their reference files.

## The work

- `#1895` this note; T0, by hand.
- `#1921` the kept log, and the one place where an old shape becomes the current one; T3; by hand, in the first publication; first; **pivot of the kept log**.
- `#1922` the optional fields of an event, those of what a run consumed, and the five families of events, in three steps; T3, a candidate to have its tier said with the request; after `#1921`, this note and the queued stream on a limit of one model (`#1847`); **first of the group on `events.ts`**.
- `#1923` the work fills the fields it can; T2; after `#1922`.
- `#1937` the project file is pinned by a reference file; T2; waits for nothing; **pivot of `project.ts`**.
- `#1938` the trunk is a plain branch name, and a notice goes over an encrypted connection; T2; after `#1937`.
- `#1940` what boros already asked of itself is known by a key; T2; the stream it came after (`#1855`) is in the trunk (`61dbf987`), so it waits for nothing.
- `#1936` a stream that is taken up again says how its reason was taken; T3; after `#1921`, the net of the kernel (`#1935`) and this note.
- `#1939` the small schemas of the project file are declared once; T2; after `#1937` and this note; **last on `project.ts` but for `#2105` and `#1990`, later**.
- `#1924` a boros that starts writes one row; T3; after this note.
- `#1952` events carry facts, and the sentence is written where it is shown; T3, later; after `#1943`, `#1951`, the sweeps of the kernel (`#1829`) and this note.

`events.ts` takes additions only, one open unit at a time: `#1847`, then `#1922`, then `#2109`, then the others as they are ready (`#1812`, `#2036`, `#1936`, `#2106`, `#2110`, `#1952`, `#2259`, later `#1977`).
On `project.ts` each addition after `#1937` rewrites the reference file on purpose (`#1938`, `#1969`, later `#2105` and `#1990`); `#2032` restructures it; `#1939` comes after `#1938`, `#1969` and `#2032`, and leaves the reference file as it was.

## The shape when it is done

The kept log is the folder `packages/kernel/src/testing/kept-log/`, one file for each recorded line:

- `events/<Type>.<what it shows>.json` is one event as the store keeps it, `{ "meta": ..., "body": ... }`; `effects/<Kind>.<what it shows>.json` is one effect body.
- `commands/<Type>.<what it shows>.json` is one command as `StreamCommandSchema` reads it, written by hand: the store keeps the type of a command and not its body (`packages/adapters/store-sqlite/src/schema.ts:52-62`).
- `streams/<name>.jsonl` is one whole stream, an event a line, and `streams/<name>.ends.json` is the status it ends in.
- One test of the kernel reads the folder: every file passes the reader and its schema, every stream replays through the reader and `evolve` to the status it ends in, and every member of the three unions has a file.
- A unit that adds a field, a type or a value adds files; no unit changes or removes one, and when a file stops reading, the reader is mended.
- The check that refuses an edited or removed file is `#2073`, by hand.
- What a line keeps of a real log, and what a program replaces in it, is in the table below; a made-up address is on `forge.test` (`packages/kernel/src/testing/walk.ts:78`).

The reader is `packages/kernel/src/work/stored.ts`, exported by the kernel:

- `storedEvent(body: unknown): unknown` and `storedEffect(body: unknown): unknown` answer what a row holds in the shape that today's schema reads; today each answers what it was given.
- `eventIn` and `pendingIn` (`packages/adapters/store-sqlite/src/rows.ts:58-87`) call it between the JSON and the schema, and hand what it answers to the schema and to `whyNoEvent` (`packages/application/src/log.ts:38`); the replay of `boros doctor` (`#2008`) and the test of the kept log read through the same calls.
- Its first case is an `ExecuteRun` stored with `continues`, which `#1945` reshapes (`docs/design/stream-state.md`).

Every field that a unit adds to the log, all absent from every event already written, and all optional but for `replaced` and `replacement`, whose event is new with them:

| Field                                                                                        | On                                                                                   | Declared by                                   | Filled by                                                                    |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------------- |
| `base`, the commit of the trunk under the workspace of the run                               | the events of a run that ended (`ranFields`, `work/events.ts:29-34`) and `ReportRun` | `#1922`                                       | the run, from `carry-out-run.ts`, through `trunkCommitUnder`                 |
| `commit`, `gates`, `remote: true`                                                            | `GatesPassed` (`events.ts:86`) and the outcome `passed` (`commands.ts:35`)           | `#1922`                                       | the round of gates that passed, from `carry-out-gates.ts`                    |
| `onto`, the commit of the trunk under a rebase                                               | `StreamRebased` (`events.ts:190`) and the outcome `rebased` (`commands.ts:53`)       | `#1922`                                       | nothing yet                                                                  |
| `corrects`, the stream that a request corrects                                               | `StreamOpened`, `StreamPlanned`, `OpenStream`, `PlanStream`                          | `#1922`                                       | nothing yet                                                                  |
| `model`, the model that answered, and the fields named by `docs/design/runtimes-and-jobs.md` | `RunUsageSchema` (`work/run.ts:43-53`), so every event and report with a usage       | `#1922`, step 2                               | `model`: `runtime-claude`, `runtime-scripted`; others but the next: `#1816`  |
| `commandsMs`, how much of `durationMs` passed while at least one tool call was open          | `RunUsageSchema`, so every event and report with a usage                             | `#2314`                                       | `runtime-claude`, also for a session that left no result                     |
| `cause`                                                                                      | `RunFailed` and the outcome `failed` of a run                                        | `#2036`                                       | `#2036`, `#1816`                                                             |
| `texts`                                                                                      | `ranFields` and `ReportRun`                                                          | `#2106`                                       | `#2106`                                                                      |
| `notRun`, `notDone`, `noticed`, `disputed`                                                   | `RunSucceeded` and the outcome `succeeded`                                           | `#1812`, kernel part                          | `#1812`, `#1810`                                                             |
| `unverified`, `before`                                                                       | `ReviewPassed`, `ReviewRejected` and their outcomes                                  | `#1812`, kernel part                          | `#1810`                                                                      |
| `passable`, `shown`                                                                          | `StepDiagnosed` and the outcome `diagnosed`                                          | `#1977`, later (`docs/design/agent-texts.md`) | `#1977`                                                                      |
| `stopped`: `refused`, `out_of_tries` or `neither`                                            | `StreamResumed` (`events.ts:206`), beside `repair`                                   | `#1936`                                       | the decision; an event without it folds by today's rule (`resume.ts:95-129`) |
| `after`, the streams it comes after                                                          | `StreamOpened`, `StreamPlanned`, `OpenStream`, `PlanStream`                          | `#2109`                                       | the request                                                                  |
| `cameAfter`                                                                                  | `StreamParked` with the reason `after_ended`                                         | `#2109`                                       | the decision on `AfterEnded`                                                 |
| `chainRoot`, the stream at the root of the chain, when it is not `cameAfter`                 | `StreamParked` with the reason `after_ended`, and `AfterEnded` with how it ended     | `#2304`                                       | `packages/application/src/after.ts`, through the decision on `AfterEnded`    |
| `replaced` and `replacement`, a name in `after` and the one that takes its place             | the new event `AfterReplaced` and the new command `ReplaceAfter`                     | `#2304`                                       | the request that says `replaces`                                             |
| `interview`, the id of an answer                                                             | `StreamOpened` and `OpenStream`                                                      | `#2110`                                       | accepting                                                                    |
| `policyHash`, a short hash of the policy in force                                            | `PlanningStarted`, `RunStarted`, `DiagnosisStarted`, `ChangeAssessed`                | `#2259`                                       | `#2259`; on `ChangeAssessed` only when it names a `reviewer`                 |
| `borosCommit`, the commit of the boros that runs the work                                    | `PlanningStarted`, `RunStarted`, `DiagnosisStarted`, `ChangeAssessed`                | `#2259`                                       | `#2259`; on `ChangeAssessed` only when it names a `reviewer`                 |
| `paths`, the patterns of the paths a step expects to change                                  | a step of a plan (`work/plan.ts`), so every event, command and effect with a plan    | `#2198`, step 1                               | whoever writes the steps; compared with what the step changed at its seal    |
| `outside`, how many paths a step changed outside its list, and the first of them             | `StepSealed`, `ReportSeal`, and each step of `ReviewChange`                          | `#2198`, step 2                               | the application, from `carry-out-seal.ts`                                    |
| `expectedPaths`, the patterns that the commit of a seal is compared with                     | the effect `SealStep`                                                                | `#2198`, step 2                               | the kernel, from the `paths` of the step, or of every step for a repair      |
| `standsOn`, the place of the earlier run of the checks that the trunk stands on              | `TrunkPassed` and the outcome `passed` of a reading of the trunk                     | `#2314`, step 1                               | the GitHub adapter, from the name of a check of the trunk                    |
| `clashing`, how many files clashed with the trunk, and the first of them                     | the outcome `conflict` of `ReportIntegration` and the feedback `conflict`            | `#2332`                                       | the workspaces, through the decision that grants the retry                   |
| `checksNext: true`, that the remote checks of the whole change are next                      | `ReportSeal`                                                                         | `#2314`, step 2                               | the application, from `carry-out-seal.ts`                                    |
| `writtenBySteps`, the steps that wrote the lines a refusal of the whole change names         | `GatesFailed`, the outcome `failed` of `ReportGates`, and two kinds of feedback      | `#2314`, step 4                               | the round of the checks at the remote, from `carry-out-gates.ts`             |

- `writtenBySteps` holds the indexes of the steps in order and each once, on the feedback `change_refused` and `broken_after_rebase` too, and is absent when no step was found, as in every refusal written before it.
- `decide` copies `base`, `commit`, `gates` and `remote` from a report that holds them into the event, and reads none of them; the last word of a run that was told to stop is a `WorkStopped`, which has no `base`.
- New types and values: the event `RunRefused` (`#2036`), which spreads `ranFields` and is of the family `step`; the command `AfterEnded` (`#2109`); the event `AfterReplaced` of the family `steering`, and the command `ReplaceAfter` that asks for it (`#2304`); the outcome `refused` of a run and the park reason `model_refused` (`#2036`); the park reason `after_ended` (`#2109`); the purpose `change` of a round of gates and the feedback `change_refused` (`#2314`).
- `#2314`, step 2, adds the event `RunPastLimit`, which spreads `ranFields` and is of the family `step`, and `past_limit`, the outcome of a run and the kind of feedback that say the same.
  The event and the feedback hold `timeWentTo`: `commands`, `model` or `not_known`, decided from `commandsMs` and `durationMs` when the run is reported, so the fold needs no rule.
- The five families of events are declared as the table of `docs/design/stream-state.md` says, as the lists `StreamEventSchema` (`events.ts:273`) is built from.

What belongs to no stream, and the files a person writes:

- One table of the store holds all of it: the row of a boros that starts (`#1924`) and the one of a stop (`#2064`), the session in which boros looks at its own work (`#1856`) and the answer of an interview (`#2108`).
- A row has a kind, an instant, the project and the actor when it has them, and a body; its kinds are one closed union of the application, written and read through one method each of the store port, with a case in its suite, and each kind has a recorded line under `packages/application/src/testing/kept-rows/` (planned), kept as the kernel's are.
- A reference file of a file that a person writes is `__snapshots__/<name>.json` beside its schema, made from the input side of the schema: `packages/application/src/__snapshots__/project-file.json` (planned) (`#1937`) and `packages/kernel/src/policy/__snapshots__/policy-file.json` (planned) (`#1964`).
- The key of a fact (`#1940`) is the start of its line, up to a mark that no subject can hold, in the line of evidence that the opening event already keeps (`events.ts:45`); a line written before has no mark and is compared whole, as today.

## Decided

| The point                            | What is taken                                                                                                                                                                                                             | Why                                                                                                                                                                                                                      | It rests on                                                                                       | To change later                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| What a kept line holds of a real log | Types, fields, numbers, routes, tiers and reasons as written; every text a fixed sentence of the testing support; ids and commits replaced by a program, one value always by the same one; instants moved by one constant | The repository is public; the fold reads no text, compares ids and commits only with each other, and reads instants only in order                                                                                        | `packages/kernel/src/work/evolve.ts:181-281`; the rule that the repository holds no personal data | One-way: what was published stays published                                                    |
| The names in the table above         | As written there                                                                                                                                                                                                          | A field is read for as long as the log lasts                                                                                                                                                                             | The owner's decision that the log of an installation is permanent                                 | One-way once an event holds one                                                                |
| Where the base is said               | On the events that end a run, not on `RunStarted` or `StreamPlanned`                                                                                                                                                      | `RunStarted` is decided before a workspace is opened, and a request that brings its steps is planned before one exists                                                                                                   | `decide.ts:47-52`, `:73-77`                                                                       | One-way                                                                                        |
| Where the model is said              | In what a run consumed                                                                                                                                                                                                    | One field reaches the seventeen events that carry a usage, and only a runtime knows which model answered; the model that was asked is already in each route                                                              | `run.ts:43-53`; `events.ts:51`, `:75`                                                             | One-way                                                                                        |
| Fields that nothing filled at first  | `base`, `onto` and `corrects` are declared in `#1922` all the same                                                                                                                                                        | One request and one word of the owner on `events.ts`, the file every unit adds to, in place of three later                                                                                                               | Judgment                                                                                          | One-way for the names                                                                          |
| What is of no stream                 | A table of the store, not an event without a stream                                                                                                                                                                       | An event needs a stream and a place in it, and every reader of the log reads by stream                                                                                                                                   | `packages/kernel/src/envelope/event.ts:24-35`; `schema.ts:20-27`                                  | One-way once a row is written                                                                  |
| The layout of the kept log           | One file for each recorded line and each whole stream, not one file, nor one for each type                                                                                                                                | Eight units lock "the kept log" in the plan; one file makes every two of them meet at its end, one file a type makes the three units that add to `RunSucceeded` meet; with one file a line no two meet, so the lock goes | The plan's locks                                                                                  | Cheap before `#2073`; after it, one change by hand that moves the files and the check together |
| Where the reader lives               | The kernel, from `unknown` to `unknown`                                                                                                                                                                                   | Every adapter of the store and the kernel's own test read an old shape alike, and a test of the kernel imports the kernel alone                                                                                          | `AGENTS.md`, "The kernel is pure"                                                                 | Cheap                                                                                          |
| The tolerances that exist            | Each stays in its schema and gets its file                                                                                                                                                                                | Moving them changes the reader of every row for no gain                                                                                                                                                                  | `work/effects-review.ts:24-32`, `:46`; `events.ts:65`, `:99`, `:103`                              | Cheap                                                                                          |
| How a reference file judges a change | By its folder: taking a line from a file under `__snapshots__` changes a test; the API's reference files are not judges (`docs/design/api.md`)                                                                            | These two pin files that a person writes and a later boros reads; no change of the kernel and no act of the owner is needed                                                                                              | `work/risk.ts:154-167`, `:190`                                                                    | Cheap                                                                                          |
| Which whole streams are kept         | Three: the oldest that reached the trunk, one that climbed the ladder and was taken up again, one that was cancelled while an agent worked or ended above its tier; since `#2314`, one whose whole change had checks      | The oldest holds the oldest shapes; the two others reach the events it does not                                                                                                                                          | Judgment                                                                                          | Cheap: a stream may be added                                                                   |

## What each unit leaves alone

- No unit of this group renames an event, a command, an effect or a field, or lowers a limit of one.
- `#1921` adds no behaviour and moves no tolerance.
- `#1922` adds no behaviour: the fold, every decision and `addUsage` (`run.ts:66`) read none of the new fields.
- `#1923` adds one question to the port `Workspaces`, `trunkCommitUnder`, which the git adapter answers, and has `runtime-claude` and `runtime-scripted` name the model that answered; it changes no other port and no other adapter.
- `#1936` adds to `StreamResumed` and to no other event.
- `#1938` refuses more than before and renames nothing; `#1939` changes no key.
- `#1940` changes no event and no command.
- `#1924` reads no event, and puts nothing in the feed.
- `#1952` leaves every text field of an event where it is.

## Out

- A version on an event, and any rewriting of a log that exists.
- A limit on the silence of a session: only the reading is declared.
- What the API and the report show of the new fields.

## Not settled

- **Who fills `onto`.**
  The git adapter could answer it in the outcome it already gives.
  Meanwhile it is declared and stays empty, `#1923` fills `base`, `model` and what passed, and a unit of the git workspaces, which no issue names yet, takes it.
- **Who lets a request say `corrects`.**
  No issue names it in `WorkRequestSchema` (`packages/application/src/front.ts:43`); `#2067`, which counts it, meets it first and takes it, as `#2109` takes `after`.
- **The names of the streams that are kept.**
  The log of the installation was not read for this note; `#1921` picks by the three kinds above and names them in its change.
- **The table of what is of no stream.**
  The first one is in, `installation_records`, with the starts of boros and the updates of it that were refused: a row has a kind, a name when it is recorded once under it, and a body that holds its instant, and it has no recorded line yet.
  `#1856`, `#2064` and `#2108` follow it, and this note is corrected in place if one enters with another shape.
- **One name, `corrects`, for two things.**
  The field names the stream that a request corrects, and `boros interview --corrects <id>` names an earlier answer of an interview (`docs/design/interview.md`).
  Meanwhile both stay; which is renamed is the owner's, and the field is one-way once an event holds it.
- **One word, `refused`, for two things.**
  `RunRefused`, the outcome `refused` and `model_refused` (`#2036`) mean that the model refused the work, while `refused` of `stopped` here, `REFUSED` of `resume.ts:12` and `standing` (`docs/design/forge.md`) mean work that a check or a review refused.
  Meanwhile the names stay as `docs/design/runtimes-and-jobs.md` writes them; a rename is the owner's, and cheap until `#2036` is in.
- **The facts that each reason carries** (`#1952`).
  They wait for the sentences to have their home (`#1943`); meanwhile a unit that parks a stream for a new reason writes its detail as the kernel does today.

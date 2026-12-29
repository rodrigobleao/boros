# The code has no comment and no name that can be misread, package by package, and a program does the mechanical part

This group carries out `#1829`: every comment leaves the code, and every function gets a name that says what it does.
For each package a reason that a comment gave is first held by a test or by a measurement; then a program takes the comments out and applies a table of names.
When all of it is in, every prefix of `PLANNED_SWEEP_ORDER` is in `SWEPT_PATH_PREFIXES` (`tools/verify/src/names/swept.ts`), and `pnpm rules` refuses a comment or a vague name anywhere.

## The work

A package is swept after every unit that names a file of it, but for those that their notes put after its sweep; nothing else is open on it meanwhile.

- `#1909` this note. T0, by hand.
- `#1829` the scripted runtime: its reasons, then its sweep, in two steps. T3. After the form of a reason line (`#2025`) and `#2086`. It goes first, by edits and with no program: it measures what the mutation job tries for a swept package.
- `#2098` the program. T3, by hand. After the scripted runtime.
- `#2099` the name check holds three more rules. T3, by hand. After `#1941`.
- `#2100` a test may not wait an amount of time outside a loop that asks. T3, by hand. After `#2066`, `#2026` and `#2075`.
- `#2101` the two files of an enrolment take one block for each prefix. T3, by hand. After the scripted runtime.
- `#1829` the checks, the lint rules and the settings of the test runner. T3, by hand. After `#2025` and `#2101`.
- `#1829` the mutation tool. T3, by hand. After `#2098`, `#2099`, `#2101`, `#1931` and `#2084`.
- `#1829` the kernel: the reasons of its first part and of the rest (two units, T3), then two parts (T3 each). After `#2081`.
- `#1829` the application: the reasons of the use cases and texts and of the readings (two units, T2), then three parts (T3 each). After `#2082`.
- `#1829` the Claude adapter: its reasons (T3), then its sweep (T3).
- `#1829` the API: its reasons (T1), then its sweep (T3).
- `#1829` the forge adapter: its reasons (T2), then its sweep (T3).
- `#1829` the command line: its reasons (T1), then two parts (T3 each).
- `#1829` the git adapter: its sweep (T3). After its reasons (`#2027`), which belong to the note `workspace-git`.
- `#1829` the jobs: the reasons, then the sweep, in two steps (T3).
- `#1829` one unit of two steps each, the reasons and then the sweep (T3): the store adapter; the process runtime; the sandbox and the container adapters together; the notices adapter; the gates adapter; the code map adapter.

Every sweep carried by boros, but the first, comes after `#2098`, `#2099` and `#2101`.
The parts of the kernel and of the application, and the jobs, rename what other packages import: those six units are open one at a time.

## The shape when it is done

The three kinds of work, always in this order:

- **Reasons.** A comment that says why the code is not simpler becomes a reason line in a form `tools/verify/src/names/why-lines.ts` takes: held by a test named after the reason, which fails against the simpler code, or by an anchor of `docs/measurements.md` when no test can hold it; the comments of test files count too.
- **Comments.** The program takes out every comment but the lines a program reads: `// unobservable:`, `// why:`, `// expect:` in a fixture of a lint rule, and the line that names an interpreter.
- **Names.** The program applies a table of old name to new name by the language service of TypeScript, loaded over every package, so each use follows.

The program, in `tools/sweep/`, new, written with no comment; `#2098` adds that prefix to the planned order and enrols it:

- `pnpm sweep count <files>` prints, for a prefix or a list of files, its comments, the names the check refuses, and its functions over forty lines as the linter counts them.
- `pnpm sweep apply <table>` takes the comments out of the files of the table and applies its rows; run twice, it gives the same tree.
- `pnpm sweep prove <table>` compares the syntax trees before and after, and fails unless only names of the table changed and only comments left.
- `pnpm rules --as-if-swept <files>` reports what the rules would report if those files were enrolled, with the code of the check itself and not a second one (`tools/verify/src/names-not-comments.ts:53` takes the prefixes as a parameter).

The table of names:

- One JSON file for each unit, in `tools/sweep/names/` (planned), which enters with the change it made.
- A row names one declaration: its file, its old name, with the class or function that holds it for a method or a parameter, and its new name.
- A row never renames what is written outside the code: a field or a type of an event, a command or an effect, a field of the API, of the project file or of the policy, a command of the command line.

Enrolment:

- A package is enrolled once, by the unit that sweeps its last part: its prefix, exactly as `PLANNED_SWEEP_ORDER` has it, goes into `SWEPT_PATH_PREFIXES` and into the override of `biome.json` that sets `noExcessiveLinesPerFunction`, in the same change.
- An earlier part enrols nothing, whatever its request says of the list: it is done when `pnpm rules --as-if-swept` reports nothing over its files and the files of the parts before it.

The parts, where a file belongs to a part by how its name starts, a test file too:

- The kernel: first the folders `plan`, `state`, `retry`, `decide`, `evolve`, `effects` and `scenarios` of `packages/kernel/src/`, which were one folder before; then every other file, and this part enrols `packages/kernel/`.
- The application, third part: `candidate`, `checkup`, `cursor`, `front`, `index`, `log`, `ports`, `project`, `review-brief`, `run`, `troubles`, `turns`, `vendor-runtime`, and the folder `testing/`.
  These declare every name that the store, git, Claude, sandbox and container adapters import; since the line of 2026-12-24 the first three wait for the owner only in their fenced files.
  This part enrols `packages/application/`.
- The application, second part, the readings: `evidence`, `follow`, `history`, `outline`, `report`, `service`, `summary`.
- The application, first part: every other file.
- The command line, first part: `backup`, `doctor`, `init`, `installed`, `instance-lock`, `service`, `settings`; second part: every other file, and it enrols `packages/cli/`.

## Decided

| The point                            | What is taken                                                                                                                                                                                                                                                                                                          | Why                                                                                                                                                                                                                                                                | It rests on                                                                                             | To change later                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| What a table may not rename          | Nothing that is written outside the code                                                                                                                                                                                                                                                                               | The language service renames a field of a schema like any name, and the log would then hold another word                                                                                                                                                           | The skill, "Renaming safely"; record 0002; the kept log fails                                           | One-way once a log holds the new word |
| What judges a sweep                  | The mutation job, which does not try a changed line whose only change the proof by the syntax trees covers: a rename of a row of a table under `tools/sweep/names/`, a comment taken out, its layout. It tries every other changed line, one a person edited among the renamed ones too, and says how many it left out | The owner decided it on 2026-12-24. The gate reads the tables of the change and compares the trees of each file itself, as the proof does, so no record a change could edit is trusted; and `tools/verify` alone offers 3,375 wrong changes, over the cap of 3,000 | `tools/mutation/src/proof/swept.ts`; `.github/workflows/verify.yml:61`: 75 minutes, 3,000 wrong changes | Cheap: one call of the gate           |
| One enrolment for each package       | By its last part                                                                                                                                                                                                                                                                                                       | The folders of the application and the command line are flat, and the check hands the linter a folder or one whole file; so every block of the two lists names a folder or a file that is there                                                                    | `tools/verify/src/names/function-size-list.ts:11-13`                                                    | Cheap                                 |
| The third part of the application    | The files that declare what those five adapters import                                                                                                                                                                                                                                                                 | One row that renames such a name may change a file that waits for the owner                                                                                                                                                                                        | Counted over their imports at `2e09f680`                                                                | Cheap: count again                    |
| Who writes a table, and who reads it | The agent of the stream writes it; the review of the stream reads the table and the proof, not the renamed lines; the owner reads the table where the change waits for him                                                                                                                                             | A table is a few hundred rows; the lines it changes are thousands                                                                                                                                                                                                  | Judgment                                                                                                | Cheap                                 |
| Where the tables live                | Under `tools/sweep/`                                                                                                                                                                                                                                                                                                   | They are what the proof trusts                                                                                                                                                                                                                                     | Judgment                                                                                                | Cheap                                 |
| A function over forty lines          | The sweep cuts none                                                                                                                                                                                                                                                                                                    | Cutting a function is a choice of design; the count finds each before its package is swept                                                                                                                                                                         | `biome.json`: `maxLines: 40`; the skill, "Splitting a function"                                         | Cheap                                 |
| The first sweep                      | By edits, on the smallest package                                                                                                                                                                                                                                                                                      | Its count of wrong changes and its minutes size every other part                                                                                                                                                                                                   | 274 source lines, 19 comments                                                                           | Cheap                                 |
| The check before enrolment           | An argument of `pnpm rules`                                                                                                                                                                                                                                                                                            | Two checks would drift apart                                                                                                                                                                                                                                       | `names-not-comments.ts:53-65`                                                                           | Cheap                                 |

## What each unit leaves alone

- A pass of reasons writes tests, reason lines and anchors: it removes no other comment, renames nothing and changes no behaviour.
- A sweep changes no behaviour, cuts no function and moves no file; no test changes but for the names it uses and its own comments.
- A sweep adds its prefix to the two lists and edits nothing else of `tools/verify`, `lint-rules` or `biome.json`.
- A sweep merges no duplicate: a twin that the name check finds goes to a unit of its package first.
- A comment that states what a port promises becomes a case of its suite, and a decision becomes a sentence of the map, in the pass of reasons.
- The reasons of the git adapter are `#2027`'s; the sweep of that adapter writes none.
- No unit carried by boros edits the program, the name check or `PLANNED_SWEEP_ORDER`: those are by hand.

## Out

- Cutting functions, merging duplicates, moving files.
- The Markdown texts for agents in `packages/cli/skills`, and the documents.
- A rule of names beyond the three of `#2099`.

## Not settled

- **Whether the third part of the application can be smaller.**
  Only the names that the fenced files import need it since the line of 2026-12-24, and nobody counted them.
  Meanwhile the part stays as listed, which is safe.
- **How large a part may be.**
  Nobody measured what the job tries for a swept package; the first sweep does, and writes it in the measurements.
  A part that does not fit is cut again by the files it names.
- **How many functions have more than forty lines.**
  Four are known, and units of their packages cut them.
  `pnpm sweep count` is run over every prefix when the program exists; a sweep that still meets one stops and says so.
- **Whether a workspace that reaches no host can run the program, and `pnpm rules`.**
  The first sweep after `#2098` shows it.
  If it cannot, the agent writes the reasons and the table, and the program is run where the candidate is judged or by hand.
- **Whether two sweeps that enrol at once meet in `biome.json`.**
  `#2101` is by hand and nobody ran the linter over its blocks.
  Meanwhile whoever submits keeps two units that enrol neighbouring prefixes from being open together.
- **Whether a sweep that enrols may enter with no word of the owner.**
  Enrolling edits two judges, and a table is a file under `tools/`.
  It is the owner's; meanwhile each waits.

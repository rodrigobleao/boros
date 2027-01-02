# The interview: one command of the owner in, one complete answer out, and nothing asked

The owner gives one command in his own words, for a task or for a whole project.
boros reads the project and its rules, and how others do the same, and answers once: the whole behaviour of what was asked, each point the command left open already decided, what could be better than what was asked, and the work cut into units.
When all of this is in, the owner reads one answer in the language of the command and accepts it with his changes and the improvements he takes, its units open as ordinary requests, and boros asks him nothing before or after.

## The work

In the trunk:

- `#1913` the answer: its schema, the function that fits it, the intents of its units (`a483c867`).
- `#1915` a run may have the purpose of an interview (`35923b7c`).
- `#1914` the checks of an answer against a trunk (`23ea8a12`, `cad9b6c3`).
- `#1917` the port of the workspaces answers a file as the trunk has it (`1fd929f5`).
- What the rest waited for: the kept log (`#1921`, `d4a49345`), a home for a session that is of no stream (`#1856`, `84dbfd36`) and the edge between streams (`#2109`, `f31b399e`).
- The first two parts of `#2111`: the fence of a research run, and its findings (`docs/design/interview-research.md`).

To be done, in this order; 1 to 4 give an interview that runs from the command line and opens nothing.

1. The answer says what kind of thing was asked, what could be better, what others do and the stages of a large project, and the code checks each. T2. Done, in the same change as this note.
2. `#1916` the text, its place beside the five step texts, its route. T3. After 1. Done.
3. `#2108` an answer has a home. T3. After 1. Done.
4. `#1918` the run, with the commands that ask, correct, ask for the next stage and read: one run answers a checked answer; nothing opens. T2. After `#1916` and `#2108`.
5. `#2111`, its third part: an interview is given research. T3. After `#1918`.
6. The language: what is shown is put into the language of the command, and the words of the owner into English. It has no issue yet. After `#1918`.
7. `#2110` accepting opens the units, all or none, in the order the answer gives. T3. After all of the above.

Beside that order:

- `#1919` the interview is measured before it is trusted. T0, by hand. After `#1918`.
- `#1819`, its part "asking for work": the API asks, reads and accepts, and the command line accepts. T2. After `#2110` and `#2048`.

What changed from the accepted draft, which listed fourteen units:

- Its units 8 and 11 are one, `#2110`, which comes after the edge between streams: at no time does an accepted answer open units without their order.
- Its unit 10, the edge, is `#2109`, and its unit 14, research on the internet, is `#2111`; each has a note of its own.
- Its unit 12, the documents, is gone: each unit corrects what its own change makes untrue.
- Its unit 3 put the purpose of a run in the kernel; the purposes are in the application (`packages/application/src/agent/run-contract.ts:115`).
- Its unit 4 came after unit 3, and `#1916` needs nothing of `#1915`; its unit 9 was T1, and an entry that changes what is printed edits a test that exists, so it is T2.

## The shape when it is done

A source file named here without its folder is in `packages/application/src/` or one of its folders.

**The answer.**
`packages/application/src/requests/interview-answer.ts` holds `InterviewAnswerSchema`, read leniently, and each limit; `interview-json-schema.ts`, beside it, holds `INTERVIEW_JSON_SCHEMA`, with the size of each field said in its description, as `diagnosis-answer.ts` does.
In documents it is "the answer of an interview", and never a proposal: that word is for the change that a daily reading proposes.

| Field            | What it holds                                                                                                                                                                                                                                                                                                                                                                                | Limit                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `asks`           | What kind of thing was asked                                                                                                                                                                                                                                                                                                                                                                 | `project`, `feature`, `fix` or `upkeep`                                |
| `understood`     | What was asked and what it is for, as boros read it                                                                                                                                                                                                                                                                                                                                          | 500 characters                                                         |
| `said[]`         | What the command itself settled, a sentence each; never shown as a choice of boros                                                                                                                                                                                                                                                                                                           | 0 to 10; 200 each                                                      |
| `behaviour[]`    | One statement each, as a test could check it: in which case, what happens, what is seen                                                                                                                                                                                                                                                                                                      | 0 to 30; 300 each                                                      |
| `decided[]`      | `point`, `taken`, `reason`, `source` (`kind`: `code`, `rule` or `judgment`; `path`; `line`; `quote`), `change` (`cheap`, `costly` or `one-way`)                                                                                                                                                                                                                                              | 0 to 12; 200, 300, 300; `quote` 200                                    |
| `improvements[]` | `asked`, what was asked; `better`, what would be better; `reason`; `source`, what it rests on, as of a point; `cost`, what it costs against the idea as given; `replaces`, the statements whose place it would take, by id, or none; `statements`, what takes their place; `unit`, the name of the unit that would hold them, needed only when it replaces nothing; the most important first | 0 to 5; 200, 300, 300, 200; `quote` 200; `statements` 1 to 5, 300 each |
| `examined[]`     | What was looked at that could have been better, and why it stays as it is, a sentence each                                                                                                                                                                                                                                                                                                   | 0 to 5, and at least 1 with no improvement; 200 each                   |
| `market[]`       | `does`, how a product or a project like it does this; `source`, always of kind `page`: the `address` and the `quote` of the page that says it                                                                                                                                                                                                                                                | 0 to 8; 300; `quote` 200                                               |
| `out[]`          | What the work will not do, a sentence each                                                                                                                                                                                                                                                                                                                                                   | 0 to 10; 200 each                                                      |
| `stages[]`       | For a project of more than eight units: `name`, `ends` (what exists when it ends), `why` (why it comes there); empty for what is no project                                                                                                                                                                                                                                                  | 0 to 8; 100, 300, 200                                                  |
| `units[]`        | `name`, `why`, `holds` (statements and points, by id), `after` (units of this answer, or streams of the project)                                                                                                                                                                                                                                                                             | 0 to 8; `why` 300                                                      |
| `unsettled[]`    | `what`, `why`, and `taken`: what the work does meanwhile                                                                                                                                                                                                                                                                                                                                     | 0 to 3; 200, 300, 300                                                  |

- The code gives each statement and each point an id by its place in the answer as the model gave it (`b1`, `d1`), and one to each improvement, each entry of `market` and each stage (`i1`, `m1`, `s1`); `holds`, `replaces` and an acceptance name them by that id.
- An answer with a unit holds at least one statement, and an answer with no unit holds no statement, no point, no improvement and no stage: it says in `understood` that the command says too little, and it cannot be accepted.
- An answer always looks for what could be better than what was asked, also when the idea is already clear: it holds an improvement, or `examined` says what was examined and why the idea stays as it is, and an answer with neither is refused.
- An improvement stands beside what was asked: `behaviour` and `units` carry out the idea as given, and no statement, no point and no unit changes until the owner takes it.
- `statements` are written as those of `behaviour`, since once the improvement is taken they stand where the first of those that `replaces` names stood, in the unit that held them; when several units held them, in the first of those units, in the order of the answer, where the first that this unit held stood.
  With nothing to replace, they stand after the statements of the unit that the improvement names.
  A replaced statement leaves the unit that held it, and nothing else of an intent changes; a new statement has an id made of the one of its improvement (`i1.1`).
- A project that needs more than eight units, the most that the kernel holds (`packages/kernel/src/plan/plan.ts:76`), is given in stages, the first one first: `behaviour`, `decided`, `improvements` and `units` are of that first stage alone, and of a later one the answer says what its entry says.
  An answer that gives stages for what is no project, or stages and no unit, is refused.
- The next stage is a new interview, which the owner asks for: it is handed the earlier answer, reads the trunk as it is by then, and lists the stages that are left, its own first.
- The answer has no field for a question, and none for what enters the trunk by itself.
- The intent of a unit is built by code: its `why`, then each statement it holds, then what is taken for each point it holds; no reason, no path and no quote goes into an intent, and of an improvement only its `statements`, once it is taken.
- A text over its length is cut with the mark that `clipTo` leaves, but for the quote of a page (check 4); `said` or `out` over its count keeps the first ten, and `market` the first eight; the shown answer says what was cut.
- `behaviour`, `decided`, `improvements`, the `statements` of an improvement, `examined`, `stages`, `units` or `unsettled` over its count is refused, and so are an improvement with no statement and a unit whose built intent passes 8,000 characters; the refusal names the field or the unit.

**What the code checks before an answer is shown**, in this order.
Checks 1 to 3 refuse; checks 4 and 5 mark.

1. The schema, then the limits above (`#1913`), and an improvement or what was examined.
2. Coverage: every statement is held by exactly one unit, and every point by at least one (`#1914`); each statement that an improvement replaces is one of this answer, and no two improvements replace the same one; a unit that an improvement names is one of this answer, and one that replaces nothing names one.
3. Each unit can be a request: its name, fitted as the name of a stream is, is free; `after` names only units of this answer or streams of the project; the edges have no cycle (`#1914`).
4. Each source, of a point or of an improvement, is real. One of kind `code` or `rule` is when its path is a file of the commit that was read and its quote, white space joined, has at least 12 characters and is in that file (`#1914`).
   One that is not found becomes `judgment`, and the shown answer says which; the line shown is where the code found the words, not the line the model gave.
   A source of kind `page`, an `address` and a `quote`, is kept only when a fetch of the research run has that address, answered, and its text, white space joined, holds the quote of 12 characters or more; otherwise it becomes `judgment` the same way.
   Its quote has the limit of the others, 200, and one longer keeps its first 200 characters with no mark, which are still in the text that the fetch gave: a finding may quote 300.
   The model is not offered that kind for a point or an improvement until an interview is handed findings (`docs/design/interview-research.md`).
   An entry of `market` has no other kind, and the model is told to give none when it was handed no page; one whose page or quote is not found is left out, and the shown answer says how many were.
5. A unit that holds seven or more points is marked, not refused (`#1914`).
6. The code adds what the model is not trusted to say: the id of the answer, the commit that was read, the route, what the runs consumed and what the units are expected to cost (`#1918`).
7. The points are put in the order of `change`: `one-way`, then `costly`, then `cheap`, and inside one class the order given (`#1913`).

- An answer that is refused is told back once, to a second run, with the fields that were wrong (`refusalOf` names three at most); a second refusal ends the interview with its reason, and no answer is shown.
- What the units are expected to cost is worked out by the code, never by the model, from the merged streams of the project whose cost is known (`readMergedStreams` of `packages/application/src/log/merged-streams.ts`): the median of one stream, times the units of the answer.
  It is shown as a guess, and left out when there are fewer than five such streams, the fewest that the forecast of a plan takes as alike (`packages/kernel/src/policy/forecast.ts:5`).
- What is shown is text, in the language of the command: every word of an answer is shown letter by letter, and nothing in it is rendered as markup that can run or load anything.
- To cut, to join white space and to show letter by letter, the code uses `clipTo`, `oneLine` and `verbatim` of `text.ts` once `docs/design/readings.md` is in, and the functions the trunk has until then.

**The language.**

- What the owner reads is in the language of the command, and what goes on to the work, the intents of the units, is in English, as everything of the repository.
- So an answer is made and checked in English, and what is shown is put into the language of the command afterwards, text by text: each is known by the id that the code gave, or by its field and its place where it has none.
- A run of its own does that, and it is handed the texts as data; a quote, a path, an address and the name of a unit stay as they are, and a text that does not come back is shown in English.
- The run that reads the code says which language the command is in, in a field that this work adds to the answer; for a command in English there is nothing to put into another language, and no such run.
- The words of the owner that reach an intent are put into English the same way, and shown to the owner as the intent has them.
- Until this work is in, what is shown is in English.

**The run** (`#1915`, `#1916`, `#1918`).

- Its purpose is `interview`, and the contract refuses a request of that purpose whose `access` is not `read` (`run-contract.ts:151`).
- It stands where a look stands: in the repository of the project, with no file checked out (`propose.ts:251`), and reads the trunk through git at the commit its brief names; it gets no workspace and no branch.
- It is named `interview-<id>-<attempt>` under the id of the project, as a look is named (`propose.ts:87`), and a boros that starts does not end it as a stray (`stopStrays` in `work.ts`).
- Its route is `routes.interview` of the policy, or whoever plans when none is named: `interviewerOf` beside `proposerOf` (`packages/kernel/src/policy/routing.ts`).
- The text is `packages/cli/skills/interview.md`, the field is `Skills.interview` (`packages/application/src/agent/skills.ts`), and `boros doctor` names the file in `OWN_FILES` (`packages/cli/src/doctor/doctor-machine.ts:69`); `doctor-runtimes.ts:13`, beside it, already walks every route the policy gains.
- Its brief holds, in this order: the frame, which says to answer in English and to ask nothing; how to read the trunk at the commit; the guide as the trunk has it; the streams that are open and what entered lately, by title and state; the open issues that boros has read, by number, title and what was found of each; the command, as data, and whether the owner asked for research or refused it; the earlier answer, as data, when one is corrected or its next stage is asked for; the text; what to answer.
- The command and an earlier answer are handed over each under a line that says it is data, in the form of `printedBy` of `#2104` (`docs/design/agent-texts.md`), with what a person cannot see taken out by `harmless` (`docs/design/exits.md`), when those are in the trunk; `#1918` waits for neither.
- A command has at most 40,000 characters: one over it is refused before any run, and a command is never cut.
- The brief never passes 100,000 characters, less than a fifth of the 510,000 that a run request takes (`MAX_BRIEF_CHARS` in `run-contract.ts`): the command, the text and an earlier answer go whole, but for the quotes, the paths and the addresses of that answer, and the guide is cut to the room left, with a sentence on how to read the rest.
- An interview of a `project` or a `feature` always gets research, and one of a `fix` or of `upkeep` gets it by the cost of change of its points; the owner may ask for it, or refuse it, for one command (`docs/design/interview-research.md`).
  The model says the kind, and the code says how much is spent.
- With no research `market` is empty, and the shown answer says that none was made.
- An interview leaves no stream, no effect and no timer, and holds no place of the policy; when its runtime takes no work, the command says until when, and ends.

**The port** (`#1917`): `Workspaces` gains two methods, and neither reads a workspace.

- `trunkHead(project)`: the commit the trunk is at; the remote is read first when the project names one, as when a stream starts (`packages/adapters/workspace-git/src/git-workspaces.ts:133-135`).
- `trunkFile(project, path, at?)`: the text of a file at the commit named, or else at the commit the copy of the trunk holds, and nothing when that commit has no such file; it reads no remote and may be asked again.
- An interview asks `trunkHead` once and reads everything at that commit; the texts of a project (`docs/design/kits.md`) and the required checks (`#1990`) use `trunkFile`.

**Accepting** (`#2110`).

- It is a use case of the application that an entry point calls for the owner; no entry point lets boros accept.
- It names the answer and carries: the improvements taken, by id (one not named is not taken); the owner's own words for a point, in place of what was taken (a point not named is taken as recommended); the units dropped; up to which tier each unit, or all of them, enters the trunk by itself (left out, the policy says).
- The code puts his words, in English, in the place of `taken` and the statements of each improvement taken in the place of those it replaces, builds the intents again and checks again their length and all of checks 2 and 3; no source is checked again, since each unit is planned against the trunk of the moment it starts.
- `takeImprovements` (`interview-improvements-taken.ts`) does the part of the improvements: it takes all that are named at once, so their order changes nothing, checks coverage and the length of each intent again, and gives an answer that holds no improvement any more, since one that was not taken is no part of what is accepted.
- No run is made but the one that puts his words into English when they are in another language, before anything opens; when it gives no answer, nothing opens.
- What opens is the units of the answer, so of an answer in stages the first stage alone.
- Every unit opens in one transaction as `OpenStream`, with the owner as the asker (`front.ts:55-58`), so each is held to his policy (`packages/kernel/src/policy/request.ts:28`); one unit that cannot open, a name that is taken included, opens none.
- The command of each unit is made from the id of the answer and the name of the unit, with the digest that the entry point hands in (`front.ts:66`, `:84`); so an answer is accepted once, and a second acceptance opens nothing, whatever it carries.
- `OpenStream` and `StreamOpened` gain one optional field, `interview`: the id of the answer.
- Each stream carries what it comes after, as `#2109` defines it; a unit that another comes after cannot be dropped alone.
- A dropped unit takes its statements with it, and each point that only dropped units held.
- A correction of what was understood is not an acceptance: it is a new command that names the earlier answer, and gives a new answer under a new id.

**The home and the entries** (`#2108`, `#1918`, `#1819`).

- The work of `#1856` left a home for a session that is of no stream, a run of a look: the table `looks` of the store, a row for each run by its name in the project, with what it consumed, how it ended, the streams it opened and what a daily reading found (`reports/look.ts`; `recordLook` and `looksOf` of `ports.ts`).
- A row of `looks` is written once and never changed, and each run there is counted as a look by the report and the summary, which add what it consumed to the total of its period.
- An interview is no look: it has several runs and one answer, with an acceptance that comes later, and among the looks each of its rows would be counted as one, and every reading of the looks would load the commands and the answers.
- So `#2108` gives it a table of its own beside that one, `interviews`, as the stops of a queue have (`packages/adapters/store-sqlite/src/schema.ts:149`), with a row for each entry (`interview-home.ts`): a run by its name in the project, the answer by its id, and the acceptance by the id of its answer.
- Entries are only added: none is changed or replaced, the same one kept twice is one, and another under a name that is taken changes nothing.
- The entry of the answer keeps the command as typed, the answer as it was checked and as it was shown, the commit it was read at, the route that answered, what its units are expected to cost when that could be guessed, the research with each question that left the machine, and the id of the earlier answer that it corrects or goes on from.
- The entry of a run keeps what it consumed, which counts in the total of its period as that of a look does; it is kept whether or not an answer came of it.
- The acceptance stands beside the answer, which stays as it was, and keeps what the owner took and changed: the improvements by id, the words of the owner for a point, the units dropped, and up to which tier a unit, or all of them, enters by itself.
  An answer is accepted once, and an acceptance of an answer that is not kept records nothing.
- An answer or an acceptance that this boros cannot read is told as that, and never as none.
- An earlier answer, corrected or gone on from, is found there by its id, as it was.
- The command as typed stays in the store of the machine: it is written in no intent, no event of a stream and no file of a repository.
- `#2108` appends its change of the tables as `docs/design/store.md` says, and gives it no number ahead.
- Command line, with the run (`#1918`): `boros interview <file> [--json]`, where the file is the command as text, with `--corrects <id>` when it corrects an earlier answer; `boros interview --next <id>`, which asks for the next stage of an answer and takes no file, since the command is the one of that answer; and `boros answer <id> [--json]`.
- With the research (`#2111`), `--research` and `--no-research` on `boros interview` ask for it and refuse it for that command; with `#1819`, `boros accept <id> [<file>]`, where the file is what was changed, as JSON.
- What these commands do lives in `packages/cli/src/commands/interview.ts` (planned); `packages/cli/src/commands/command-table.ts` gains one entry for each, and `command-line.ts`, beside it, their options.
- `interview`, `answer` and `accept` refuse a data folder that holds no installation, as the commands that read do (`packages/cli/src/commands/installed.ts:9`).
- API (`#1819`): `POST /v1/projects/{project}/interviews` answers the id at once; `GET /v1/projects/{project}/interviews/{interview}` reads the answer; `POST /v1/projects/{project}/interviews/{interview}/accept` accepts it.

**The documents each unit corrects.**

- `#1918`: one dated line in `docs/adr/0006-autonomy-without-consultation.md`, whose line 38 names the policy as the only control before the work; a paragraph before "Nobody is asked" in "The life of a request" of `docs/architecture.md`; a row of the threat model for a source that is not real and for an answer shown as more than text.
- `#2110`: a row of the threat model for an answer that is accepted by someone who may not ask, accepted twice, or opened in part.
- `#1819`: the entries `request-in-plain-language` and `interview` of `docs/parity/capabilities.yaml`.
- No unit adds a decision record (25 of 25), a term of the glossary (15 of 15) or a line of `AGENTS.md` (120 of 120).

## Decided

| The point                                                 | What is taken                                                                                                                                             | Why                                                                                                                                                                                                                          | What it rests on                                                                                                          | To change later                          |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| What a stream says of its answer                          | One optional field, `interview`, on `OpenStream` and `StreamOpened`                                                                                       | The history of a stream says where its request came from, as it says an issue or the facts of a look                                                                                                                         | `packages/kernel/src/state/events.ts:41-50`; an event is never changed                                                    | One-way                                  |
| Which of the owner's words can reach a pull request       | Only the words he puts in place of a point, put into English, inside an intent; never the command as typed                                                | A pull request says what was asked to whoever reads the repository, where everything is in English; decided by the owner, 2026-12-29                                                                                         | `docs/threat-model.md:173-176`                                                                                            | One-way for what was published           |
| How accepting twice opens once                            | The id of each command is made from the answer and the unit                                                                                               | The same rule as the command of an issue; the log alone holds it, and the acceptance beside the answer says what was taken                                                                                                   | `docs/adr/0023-an-issue-is-a-way-to-ask-and-the-log-stays-the-truth.md:19-22`; `front.ts:84`                              | Costly                                   |
| What waits for the owner's reading                        | Nothing: no stream, no effect, no timer, no place                                                                                                         | An answer not yet accepted is before the request, and a wait would be the one that record 0017 removed                                                                                                                       | `packages/kernel/src/state/commands.ts:96-97`; `docs/adr/0017-a-stream-can-be-stopped-taken-up-again-and-let-in.md:69-74` | Costly                                   |
| Whether a run holds a place of the policy                 | No; it starts at once, bounded by the limits of one run                                                                                                   | A place is of a stream and is counted by the scheduler; a look holds none; the runs of one command go one after the other, and the code says which there are                                                                 | `packages/kernel/src/policy/policy.ts:284-289`; `packages/cli/src/service/daily-readings.ts:19-28`; `ask-runtime.ts:81`   | Cheap                                    |
| Whether a small, complete command goes past the interview | No; `boros submit`, the API and an issue stay as they are, and the owner chooses the entry                                                                | No program can tell a complete command from one that says too little, and a model does not do it reliably                                                                                                                    | Judgment, on a published measurement of underspecified tasks                                                              | Cheap                                    |
| Where what the owner corrects again and again is kept     | With each accepted answer, as what he changed; nothing reads it back                                                                                      | A correction that repeats belongs in the guide or in a check, where every run reads it, and the interview reads the guide                                                                                                    | `AGENTS.md:45`; judgment                                                                                                  | Cheap                                    |
| The size of the text                                      | Its own row in the check of `#1973`: 3,000 characters for `interview.md`, 1,800 for the step texts                                                        | It is read once for a command, not on every run, and holds the one list no field can hold; a text left out of a check grows                                                                                                  | Measured: 2,916 characters as drafted, 1,769 for the longest of the five                                                  | Cheap                                    |
| Where the run stands                                      | In the repository, as a look does; no workspace                                                                                                           | A workspace is the folder and the branch of a stream, and nothing gives them back for what is no stream                                                                                                                      | `ports.ts:197-199`, `:260-261`; `proposal.ts:73`                                                                          | Cheap                                    |
| How fresh the trunk is                                    | The remote is read first, once, and all is read at that commit                                                                                            | Work pushed by hand moves the remote and not the copy; version 0.4 answered from code 164 commits behind                                                                                                                     | `docs/adr/0021-the-trunk-of-a-project-is-the-branch-of-its-remote.md:15-17`                                               | Cheap                                    |
| One method on the port, or two                            | Two: the interview needs the remote read, a run that is handed a text must not wait for a remote                                                          | A reading that may fail on the network is kept apart from one that cannot                                                                                                                                                    | Judgment; the issue says one                                                                                              | Cheap until `#2107` and `#1990` use them |
| Over a limit: cut or refuse                               | Texts are cut; of what others do the first are kept; statements, points, improvements, what was examined, stages, units and what is unsettled are refused | What would be left out is work that was asked for, or something the owner must see; what others do only shows what an answer rests on                                                                                        | `carry-out-planning.ts:40-41`; `run-contract.ts:191-192`                                                                  | Cheap                                    |
| A source that is not found                                | It becomes `judgment`, and is marked                                                                                                                      | Dropped in silence, a point would look checked; a short quote is found in any file                                                                                                                                           | `propose.ts:55-56`, `:179-180`; published: about three in ten citations of models that search misstate their source       | Cheap                                    |
| A unit of seven points or more                            | Marked, not refused                                                                                                                                       | 0 of 8 plans that took seven or more things for granted were approved at first review, against 14 of 33: too few to refuse on                                                                                                | A measurement of the log of one installation, 41 plans                                                                    | Cheap                                    |
| Whether boros says what could be better                   | Always looked for; at most five, beside what was asked, or none and what was examined                                                                     | Whoever asks gets one answer that also looks for what could be better, in a clear idea too; looking is an obligation and finding is not, since a model that must find something invents it; decided by the owner, 2026-12-29 | The owner's decision                                                                                                      | Cheap                                    |
| What an improvement changes                               | Nothing until it is taken; then its statements take the place of those it names or, when it names none, are added to the unit it names                    | What was asked stands until the owner takes something else; decided by the owner, 2026-12-29; and an improvement may add something and take the place of nothing                                                             | The owner's decision; judgment, for the one that adds                                                                     | Cheap                                    |
| Whether an answer says what others do                     | Yes, each point with its page; one that is not found is left out, and counted                                                                             | The answer rests on what the market does, and an entry with no page shows nothing; decided by the owner, 2026-12-29                                                                                                          | Check 4                                                                                                                   | Cheap                                    |
| The language of an answer                                 | Made and checked in English; shown in the language of the command                                                                                         | The owner reads the language of the command, and the work is in English as everything of the repository; decided by the owner, 2026-12-29                                                                                    | `AGENTS.md:104`                                                                                                           | Cheap                                    |
| The size of a command                                     | 40,000 characters; one over it is refused, and none is cut                                                                                                | A command may ask for a whole project, and what a cut leaves out would be lost in silence; decided by the owner, 2026-12-29                                                                                                  | `run-contract.ts:25`                                                                                                      | Cheap                                    |
| A project of more than eight units                        | Stages, at most eight, with the units of the first alone                                                                                                  | The kernel holds eight, and a later stage is cut into units against the trunk that the earlier one leaves; decided by the owner, 2026-12-29                                                                                  | `packages/kernel/src/plan/plan.ts:76`                                                                                     | Cheap                                    |
| Who says what the units will cost                         | The code, from the merged streams; called a guess, and left out when they are too few                                                                     | A model does not know what a stream of the project costs, and the log does; decided by the owner, 2026-12-29                                                                                                                 | `packages/application/src/log/merged-streams.ts`                                                                          | Cheap                                    |
| Where an answer is kept                                   | A table of its own beside `looks`                                                                                                                         | A look is one run and is counted as a look; an interview is several runs and one answer, and its acceptance is an entry of its own                                                                                           | `packages/adapters/store-sqlite/src/schema.ts:114`, `:149`                                                                | One-way once a row is written            |

## What each unit leaves alone

- `#1913` reads no file, calls no port, and nothing calls it; it leaves the limits of `packages/kernel/src/plan/plan.ts` as they are, and the outcome of a step to `#1822`.
- The answer, 1 of the order, is pure, as `#1913` is: no text for the agent, no run, no store, no command, no research and no accepting.
- `#1914` is pure: it is given the files as values and calls no port, and `#1918` reads them through the port.
- `#1915` changes the list of purposes, the rule of the contract, the scripted runtime and the fake of the tests; no route, no text, nothing of the Claude adapter.
- `#1916` leaves `RunPurposeSchema`, `AGENTS.md` and the check of the size of a text (`#1973`) alone.
- `#1917` adds the two methods, the git adapter, the fake and the cases of the suite; it moves no caller, not the guide (`#2107`) and not the required checks (`#1990`).
- `#1918` changes no table, since it keeps an answer through what `#2108` made, no event and nothing of the kernel, adds no route of the API, and opens nothing.
- `#2108` changes nothing of `looks` and adds no event of a stream.
- `#2110` does not define the edge between streams (`#2109`, `docs/design/stream-order.md`) and adds no entry.
- `#1819` adds entries only: every rule stays in the application.

## Out

- A question to the owner, a round of questions, or a conversation kept between two commands.
- Research on the internet: `docs/design/interview-research.md`.
- The edge between streams itself, and units that boros holds back to open later.
- The screen: asking for work there is this interview, and its pages are the brief of the screen.
- Handing the next interview what the owner corrected before.
- A design note written by an interview for its units, and an interview over more than one project.
- A change to how a plain request is asked, planned or held.

## Not settled

- **How much room `command-table.ts` has**: it has 257 lines as a text, of the 300 that a source file may have; `#1918` adds two entries that only call the file of the interview, and comes after `#2048` if the linter refuses them.
- **Whether a text says the same in the other language**: no program can tell; meanwhile the home keeps the answer as it was checked beside the one that was shown, and only the checked one reaches an intent.
- **Whether units opened from an answer are approved more often at first review**: the draft asked for it, and `#1919` cannot measure it before `#2110`; meanwhile the field `interview` makes those streams countable in the report.
- **A unit whose every statement went to another with an improvement**: it stays in the answer, with its reason and its points alone; meanwhile the owner may drop it when accepting.
- **Every limit above**: none was measured; each is a named constant, and `#1919` says which to move.
- **One name, `said`, for two fields**: `said[]` here is what the command settled, and an event view of the API says its line as `said` (`docs/design/api.md`); meanwhile both stay, and which is renamed is the owner's.
- **One name, `corrects`, for two things**: `--corrects <id>` names an earlier answer, and the field `corrects` of an opening names the stream that a request corrects (`docs/design/log-and-formats.md`); meanwhile both stay, and which is renamed is the owner's.

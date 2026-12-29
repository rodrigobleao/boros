# The interview: one command of the owner in, one complete answer out, and nothing asked

The owner gives one command in his own words.
boros reads the project and its rules and answers once: the whole behaviour of what was asked, each point the command left open already decided, and the work cut into units.
When all of this is in, the owner reads one answer and accepts it with his changes, its units open as ordinary requests, and boros asks him nothing before or after.

## The work

In the order the edges give; units 1 to 7 give an interview that runs from the command line and opens nothing.

1. `#1913` the answer: its schema, the function that fits it, the intents of its units. T2. After this note.
2. `#1915` a run may have the purpose of an interview. T2. After this note.
3. `#1917` the port of the workspaces answers a file as the trunk has it. T2. After this note.
4. `#1916` the text, its place beside the five step texts, its route. T3. After this note.
5. `#1914` the checks of an answer against a trunk. T2. After `#1913`.
6. `#1918` one run answers a checked answer, from the command line; nothing opens. T2. After `#1913` to `#1917`.
7. `#1919` the interview is measured before it is trusted. T0, by hand. After `#1918`.
8. `#2108` an answer has a home. T3. After the queued stream `look-cost` (issue `#1856`) and the kept log (`#1921`).
9. `#2110` accepting opens the units, all or none, in the order the answer gives. T3. After `#1918`, `#2108`, `#1921` and the edge between streams (`#2109`).
10. `#1819`, its part "asking for work": the API and the command line ask, read and accept. T2. After `#2110` and `#2048`.

What changed from the accepted draft, which listed fourteen units:

- Its units 8 and 11 are one, `#2110`, which comes after the edge between streams: at no time does an accepted answer open units without their order.
- Its unit 10, the edge, is `#2109`, and its unit 14, research on the internet, is `#2111`; each has a note of its own.
- Its unit 12, the documents, is gone: each unit corrects what its own change makes untrue.
- Its unit 3 put the purpose of a run in the kernel; the purposes are in the application (`packages/application/src/agent/run-contract.ts:115`).
- Its unit 4 came after unit 3, and `#1916` needs nothing of `#1915`; its unit 9 was T1, and an entry that changes what is printed edits a test that exists, so it is T2.

## The shape when it is done

A source file named here without its folder is in `packages/application/src/` or one of its folders, but for `main.ts`, the entry file of the command line.

**The answer.**
`packages/application/src/requests/interview-answer.ts` (planned) holds `InterviewAnswerSchema`, read leniently, and `INTERVIEW_JSON_SCHEMA`, with the size of each field said in its description, as `diagnosis-answer.ts` does.
In documents it is "the answer of an interview", and never a proposal: that word is for the change that a daily reading proposes.

| Field         | What it holds                                                                                                                                   | Limit                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `understood`  | What was asked and what it is for, as boros read it                                                                                             | 500 characters                      |
| `said[]`      | What the command itself settled, a sentence each; never shown as a choice of boros                                                              | 0 to 10; 200 each                   |
| `behaviour[]` | One statement each, as a test could check it: in which case, what happens, what is seen                                                         | 0 to 30; 300 each                   |
| `decided[]`   | `point`, `taken`, `reason`, `source` (`kind`: `code`, `rule` or `judgment`; `path`; `line`; `quote`), `change` (`cheap`, `costly` or `one-way`) | 0 to 12; 200, 300, 300; `quote` 200 |
| `out[]`       | What the work will not do, a sentence each                                                                                                      | 0 to 10; 200 each                   |
| `units[]`     | `name`, `why`, `holds` (statements and points, by id), `after` (units of this answer, or streams of the project)                                | 0 to 8; `why` 300                   |
| `unsettled[]` | `what`, `why`, and `taken`: what the work does meanwhile                                                                                        | 0 to 3; 200, 300, 300               |

- The code gives each statement and each point an id by its place in the answer as the model gave it (`b1`, `d1`); `holds` and an acceptance name them by that id.
- An answer with a unit holds at least one statement, and an answer with no unit holds no statement and no point: it says in `understood` that the command says too little, and it cannot be accepted.
- The answer has no field for a question, and none for what enters the trunk by itself.
- The intent of a unit is built by code: its `why`, then each statement it holds, then what is taken for each point it holds; no reason, no path and no quote goes into an intent.
- A text over its length is cut with the mark that `clipTo` leaves, but for the quote of a `page` source (check 4), and `said` or `out` over its count keeps the first ten; the shown answer says what was cut.
- `behaviour`, `decided`, `units` or `unsettled` over its count is refused, and so is a unit whose built intent passes 2,000 characters; the refusal names the field or the unit.

**What the code checks before an answer is shown**, in this order.
Checks 1 to 3 refuse; checks 4 and 5 mark.

1. The schema, then the limits above (`#1913`).
2. Coverage: every statement is held by exactly one unit, and every point by at least one (`#1914`).
3. Each unit can be a request: its name, fitted as the name of a stream is, is free; `after` names only units of this answer or streams of the project; the edges have no cycle (`#1914`).
4. Each source of kind `code` or `rule` is real: its path is a file of the commit that was read, and its quote, white space joined, has at least 12 characters and is in that file (`#1914`).
   One that is not found becomes `judgment`, and the shown answer says which; the line shown is where the code found the words, not the line the model gave.
   A source of kind `page`, an `address` and a `quote`, is kept only when a fetch of the research run has that address, answered, and its text, white space joined, holds the quote of 12 characters or more; otherwise it becomes `judgment` the same way.
   Its quote has the limit of the others, 200, and one longer keeps its first 200 characters with no mark, which are still in the text that the fetch gave: a finding may quote 300.
   The model is not offered that kind until an interview is handed findings (`docs/design/interview-research.md`).
5. A unit that holds seven or more points is marked, not refused (`#1914`).
6. The code adds what the model is not trusted to say: the id of the answer, the commit that was read, the route and what the run consumed (`#1918`).
7. The points are put in the order of `change`: `one-way`, then `costly`, then `cheap`, and inside one class the order given (`#1913`).

- An answer that is refused is told back once, to a second run, with the fields that were wrong (`refusalOf` names three at most); a second refusal ends the interview with its reason, and no answer is shown.
- What is shown is text, in English: every word of an answer is shown letter by letter, and nothing in it is rendered as markup that can run or load anything.
- To cut, to join white space and to show letter by letter, the code uses `clipTo`, `oneLine` and `verbatim` of `text.ts` once `docs/design/readings.md` is in, and the functions the trunk has until then.

**The run** (`#1915`, `#1916`, `#1918`).

- Its purpose is `interview`, and the contract refuses a request of that purpose whose `access` is not `read` (`run-contract.ts:151`).
- It stands where a look stands: in the repository of the project, with no file checked out (`propose.ts:251`), and reads the trunk through git at the commit its brief names; it gets no workspace and no branch.
- It is named `interview-<id>-<attempt>` under the id of the project, as a look is named (`propose.ts:87`), and a boros that starts does not end it as a stray (`work.ts:10`, `:69`).
- Its route is `routes.interview` of the policy, or whoever plans when none is named: `interviewerOf` beside `proposerOf` (`packages/kernel/src/policy/policy.ts:324`).
- The text is `packages/cli/skills/interview.md` (planned), the field is `Skills.interview` (`ports.ts:292`), and `boros doctor` names the file in `OWN_FILES` (`packages/cli/src/doctor/doctor-machine.ts:69`); `doctor-runtimes.ts:13`, beside it, already walks every route the policy gains.
- Its brief holds, in this order: the frame, which says to answer in English and to ask nothing; how to read the trunk at the commit; the guide as the trunk has it; the streams that are open and what entered lately, by title and state; the command, as data; the earlier answer, as data, when the command corrects one; the text; what to answer.
- The command and an earlier answer are handed over each under a line that says it is data, in the form of `printedBy` of `#2104` (`docs/design/agent-texts.md`), with what a person cannot see taken out by `harmless` (`docs/design/exits.md`), when those are in the trunk; `#1918` waits for neither.
- The brief never passes 40,000 characters, a fifth of what a run request takes (`run-contract.ts:25`): the command, the text and an earlier answer go whole, and the guide is cut to the room left, with a sentence on how to read the rest.
- A command of more than 4,000 characters is refused before any run.
- An interview leaves no stream, no effect and no timer, and holds no place of the policy; when its runtime takes no work, the command says until when, and ends.

**The port** (`#1917`): `Workspaces` gains two methods, and neither reads a workspace.

- `trunkHead(project)`: the commit the trunk is at; the remote is read first when the project names one, as when a stream starts (`packages/adapters/workspace-git/src/git-workspaces.ts:133-135`).
- `trunkFile(project, path, at?)`: the text of a file at the commit named, or else at the commit the copy of the trunk holds, and nothing when that commit has no such file; it reads no remote and may be asked again.
- An interview asks `trunkHead` once and reads everything at that commit; the texts of a project (`docs/design/kits.md`) and the required checks (`#1990`) use `trunkFile`.

**Accepting** (`#2110`).

- It is a use case of the application that an entry point calls for the owner; no entry point lets boros accept.
- It names the answer and carries: the owner's own words for a point, in place of what was taken (a point not named is taken as recommended); the units dropped; up to which tier each unit, or all of them, enters the trunk by itself (left out, the policy says).
- The code puts his words in the place of `taken`, builds the intents again and runs checks 1 to 3 again; no run is made, and no source is checked again, since each unit is planned against the trunk of the moment it starts.
- Every unit opens in one transaction as `OpenStream`, with the owner as the asker (`front.ts:55-58`), so each is held to his policy (`packages/kernel/src/policy/request.ts:28`); one unit that cannot open, a name that is taken included, opens none.
- The command of each unit is made from the id of the answer and the name of the unit, with the digest that the entry point hands in (`front.ts:66`, `:84`); so an answer is accepted once, and a second acceptance opens nothing, whatever it carries.
- `OpenStream` and `StreamOpened` gain one optional field, `interview`: the id of the answer.
- Each stream carries what it comes after, as `#2109` defines it; a unit that another comes after cannot be dropped alone.
- A dropped unit takes its statements with it, and each point that only dropped units held.
- A correction of what was understood is not an acceptance: it is a new command that names the earlier answer, and gives a new answer under a new id.

**The home and the entries** (`#2108`, `#1918`, `#1819`).

- Until `#2108` is in, the folder of the run is the only copy of an answer, and the earlier answer of a correction is found by the name of its run.
- The home is the one that `look-cost` builds for a session that is of no stream; it keeps, by the id of the answer, the command as typed, the answer as shown, what the owner changed, and what the run consumed, which counts in the total of its period.
- The command as typed stays in the store of the machine: it is written in no intent, no event of a stream and no file of a repository.
- `#2108` appends its change of the tables as `docs/design/store.md` says, and gives it no number ahead.
- Command line: `boros interview <file> [--json]` (`#1918`), where the file is the command as text; then `--corrects <id>` on it, `boros answer <id> [--json]` and `boros accept <id> [<file>]`, where the file is what was changed, as JSON (`#1819`).
- The use case of `#1918` already takes the id of an earlier answer; only its flag waits for `#1819`, so that `#1918` adds no option to `main.ts`.
- What these commands do lives in `packages/cli/src/commands/interview.ts` (planned); `main.ts` gains its import and one line of the table for each (`packages/cli/src/main.ts:171`).
- `interview`, `answer` and `accept` refuse a data folder that holds no installation, as the commands that read do (`packages/cli/src/commands/installed.ts:9`).
- API (`#1819`): `POST /v1/projects/{project}/interviews` answers the id at once; `GET /v1/projects/{project}/interviews/{interview}` reads the answer; `POST /v1/projects/{project}/interviews/{interview}/accept` accepts it.

**The documents each unit corrects.**

- `#1918`: one dated line in `docs/adr/0006-autonomy-without-consultation.md`, whose line 38 names the policy as the only control before the work; a paragraph before "Nobody is asked" in "The life of a request" of `docs/architecture.md`; a row of the threat model for a source that is not real and for an answer shown as more than text.
- `#2110`: a row of the threat model for an answer that is accepted by someone who may not ask, accepted twice, or opened in part.
- `#1819`: the entries `request-in-plain-language` and `interview` of `docs/parity/capabilities.yaml`.
- No unit adds a decision record (25 of 25), a term of the glossary (15 of 15) or a line of `AGENTS.md` (120 of 120).

## Decided

| The point                                                 | What is taken                                                                                      | Why                                                                                                                           | What it rests on                                                                                                         | To change later                          |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| What a stream says of its answer                          | One optional field, `interview`, on `OpenStream` and `StreamOpened`                                | The history of a stream says where its request came from, as it says an issue or the facts of a look                          | `packages/kernel/src/work/events.ts:41-50`; an event is never changed                                                    | One-way                                  |
| Which of the owner's words can reach a pull request       | Only the words he puts in place of a point, inside an intent; never the command as typed           | A pull request says what was asked to whoever reads the repository                                                            | `docs/threat-model.md:173-176`                                                                                           | One-way for what was published           |
| How accepting twice opens once                            | The id of each command is made from the answer and the unit                                        | The same rule as the command of an issue; no list of accepted answers is kept beside the log                                  | `docs/adr/0023-an-issue-is-a-way-to-ask-and-the-log-stays-the-truth.md:19-22`; `front.ts:84`                             | Costly                                   |
| What waits for the owner's reading                        | Nothing: no stream, no effect, no timer, no place                                                  | An answer not yet accepted is before the request, and a wait would be the one that record 0017 removed                        | `packages/kernel/src/work/commands.ts:96-97`; `docs/adr/0017-a-stream-can-be-stopped-taken-up-again-and-let-in.md:69-74` | Costly                                   |
| Whether a run holds a place of the policy                 | No; it starts at once, bounded by the limits of one run                                            | A place is of a stream and is counted by the scheduler; a look holds none; one command is one run and at most one more        | `packages/kernel/src/policy/policy.ts:284-289`; `packages/cli/src/service/daily-readings.ts:19-28`; `ask-runtime.ts:81`  | Cheap                                    |
| Whether a small, complete command goes past the interview | No; `boros submit`, the API and an issue stay as they are, and the owner chooses the entry         | No program can tell a complete command from one that says too little, and a model does not do it reliably                     | Judgment, on a published measurement of underspecified tasks                                                             | Cheap                                    |
| Where what the owner corrects again and again is kept     | With each accepted answer, as what he changed; nothing reads it back                               | A correction that repeats belongs in the guide or in a check, where every run reads it, and the interview reads the guide     | `AGENTS.md:45`; judgment                                                                                                 | Cheap                                    |
| The size of the text                                      | Its own row in the check of `#1973`: 3,000 characters for `interview.md`, 1,800 for the step texts | It is read once for a command, not on every run, and holds the one list no field can hold; a text left out of a check grows   | Measured: 2,916 characters as drafted, 1,769 for the longest of the five                                                 | Cheap                                    |
| Where the run stands                                      | In the repository, as a look does; no workspace                                                    | A workspace is the folder and the branch of a stream, and nothing gives them back for what is no stream                       | `ports.ts:197-199`, `:260-261`; `proposal.ts:73`                                                                         | Cheap                                    |
| How fresh the trunk is                                    | The remote is read first, once, and all is read at that commit                                     | Work pushed by hand moves the remote and not the copy; version 0.4 answered from code 164 commits behind                      | `docs/adr/0021-the-trunk-of-a-project-is-the-branch-of-its-remote.md:15-17`                                              | Cheap                                    |
| One method on the port, or two                            | Two: the interview needs the remote read, a run that is handed a text must not wait for a remote   | A reading that may fail on the network is kept apart from one that cannot                                                     | Judgment; the issue says one                                                                                             | Cheap until `#2107` and `#1990` use them |
| Over a limit: cut or refuse                               | Texts are cut; statements, points, units and what is unsettled are refused                         | What would be left out is work that was asked for, or a decision the owner must see                                           | `carry-out-planning.ts:40-41`; `run-contract.ts:191-192`                                                                 | Cheap                                    |
| A source that is not found                                | It becomes `judgment`, and is marked                                                               | Dropped in silence, a point would look checked; a short quote is found in any file                                            | `propose.ts:55-56`, `:179-180`; published: about three in ten citations of models that search misstate their source      | Cheap                                    |
| A unit of seven points or more                            | Marked, not refused                                                                                | 0 of 8 plans that took seven or more things for granted were approved at first review, against 14 of 33: too few to refuse on | A measurement of the log of one installation, 41 plans                                                                   | Cheap                                    |

## What each unit leaves alone

- `#1913` reads no file, calls no port, and nothing calls it; it leaves the limits of `packages/kernel/src/work/plan.ts` as they are, and the outcome of a step to `#1822`.
- `#1914` is pure: it is given the files as values and calls no port, and `#1918` reads them through the port.
- `#1915` changes the list of purposes, the rule of the contract, the scripted runtime and the fake of the tests; no route, no text, nothing of the Claude adapter.
- `#1916` leaves `RunPurposeSchema`, `AGENTS.md` and the check of the size of a text (`#1973`) alone.
- `#1917` adds the two methods, the git adapter, the fake and the cases of the suite; it moves no caller, not the guide (`#2107`) and not the required checks (`#1990`).
- `#1918` changes no store, no event and nothing of the kernel, adds no route of the API, and opens nothing.
- `#2108` makes no second home and adds no event of a stream.
- `#2110` does not define the edge between streams (`#2109`, `docs/design/stream-order.md`) and adds no entry.
- `#1819` adds entries only: every rule stays in the application.
- The stream that prunes what runs leave on the disk (issue `#1854`) leaves the folder of a run named `interview-` alone until `#2108` is in.

## Out

- A question to the owner, a round of questions, or a conversation kept between two commands.
- Research on the internet: `docs/design/interview-research.md`.
- The edge between streams itself, and units that boros holds back to open later.
- The screen: asking for work there is this interview, and its pages are the brief of the screen.
- Handing the next interview what the owner corrected before.
- A design note written by an interview for its units, and an interview over more than one project.
- A change to how a plain request is asked, planned or held.

## Not settled

- **What home `look-cost` builds**: it is not in the trunk at `7035b1c3`, so `#2108` waits for it, and until then an answer lives in the folder of its run and `#1918` prints it.
- **How much room `main.ts` has**: it has 290 lines as a text, and the trunk holds `ports.ts` with 419 under the same rule (`biome.json:48-52`), so the rule cannot count every line, and nobody ran the linter for this note; `#1918` adds one line to the table, and comes after `#2048` if the linter refuses it.
- **Words of the owner in another language**: a point he changes enters an intent as he wrote it, and nothing translates it; meanwhile it is taken as written, and what a stream writes in files is for the check that issue `#1809` asks for.
- **Whether units opened from an answer are approved more often at first review**: the draft asked for it, and `#1919` cannot measure it before `#2110`; meanwhile the field `interview` makes those streams countable in the report.
- **Every limit above**: none was measured; each is a named constant, and `#1919` says which to move.
- **One name, `said`, for two fields**: `said[]` here is what the command settled, and an event view of the API says its line as `said` (`docs/design/api.md`); meanwhile both stay, and which is renamed is the owner's.
- **One name, `corrects`, for two things**: `--corrects <id>` names an earlier answer, and the field `corrects` of an opening names the stream that a request corrects (`docs/design/log-and-formats.md`); meanwhile both stay, and which is renamed is the owner's.

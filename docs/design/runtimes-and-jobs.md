# A run says what it consumed and why it failed, and nothing is charged that was not spent

This group works on the Claude adapter, the process runtime, the jobs, and what the kernel records of a run that ended.
When all of it is in, a cost that is not known is never written as zero, a failed run has a cause from a closed set, and a refusal by the model is an ending of its own that spends no attempt.
The report counts both, the jobs package alone answers which jobs are under way, and its files are private.

## The work

In the order a release by readiness reaches them.

- `#1905` this note. T0, by hand.
- Already in the trunk: a reading of the quota has a time limit (`#1859`, at `8b89a495`), a wait handed to a timer is capped (`#1861`, at `fb470986`), a hold of a runtime lasts at most the longest hold of the policy (`cc79cdbd`).
- `#1847` a limit of one model holds only the routes of that model. T3. Already asked of boros; first on `observer.ts`.
- `#1860` a boros that hangs without dying is started again. T2. Already asked of boros.
- `#2035` a run that did nothing is not charged, and a failure that is not about the work spends no attempt, in two steps. T2. After `#1847`.
- `#2036` a failed run says its cause, and a refusal by the model is an ending of its own. T3. After the kept log (`#1921`) and the optional fields (`#1922`). **The one unit here that changes a rule of the kernel.**
- `#1816`, the adapters' part: unknown and not zero, the silence, the cost, the refusals, the cause, in three steps. T3. After `#1922`, `#2035` and `#2036`. **Pivot of `observer.ts`.**
- `#1833` a usage limit is read with its overage. T2. After `#1847`.
- `#1816`, the report's part: sessions with cost not known, failed runs by cause. T2. After the adapters' part and `#2067`.
- `#2040` one list of the tools that write files, and one silent session. T3. After the net of the adapter (`#2039`) and `#1833`.
- `#2038` a report of a run that cannot be read fails the effect and says so. T1.
- `#2042` the jobs: private files, `catch` blocks, `ps` by its whole path, one function for the jobs under way, in two steps. T2.
- `#2043` three callers ask the jobs package for the jobs under way. T2. After `#2038` and `#2042`.
- `#2037` the look says once that the model of a route is gone, and model names sit in one file. T2. After `#1996` and `#1847`.
- `#2041` the scripts run by hand live in a folder of their own. T3.
- `#1834`, its second half: a credential of the model is not in the environment of the agent's shell. T3.
- `#1815` Claude Code never waits inside a session for a usage limit. T3. It edits `observer.ts`, so it is not open beside another unit of that file.

## The shape when it is done

What a run consumed, `RunUsageSchema` (`packages/kernel/src/plan/run.ts:43`), where every new field is optional and absent from every event already written; step 2 of `#1922` writes them and `#1816` fills them, but for `model` and `commandsMs`:

- `notKnown: true`: the four token counts, the cost and the turns are not known; they are written as zero and nobody reads them, and `durationMs` is still what boros measured.
- `longestSilenceMs`: the longest time with no message while no tool call was open; `toolOpenAtEnd`: whether one was open when the run ended.
- `commandsMs`: how much of `durationMs` passed while at least one tool call of the session was open, which is the time that went to commands and waiting; the rest is the time of the model.
  `#2314` declares it, and `runtime-claude` fills it (`commands-timed.ts`), also for a session that left no result; calls open at once count once, and one still open when the run is told to stop counts until then.
  It is absent when nobody measured it, as in a session that never spoke, and zero for a session that spoke and called no tool.
- `cacheWrite5mTokens` and `cacheWrite1hTokens`: the parts of `cacheWriteTokens` by how long they are kept; they may add to less.
- `firstTurnCacheReadTokens`, and `largestContextTokens`, the most that one turn read.
- `model`: the model that answered, which `docs/design/log-and-formats.md` puts here; step 2 of `#1922` writes it, and `runtime-claude` and `runtime-scripted` fill it.
- `refusals`: a count for each reason of a closed set: `outside_workspace`, `reads_only`, `not_for_a_run` (three of the four answers of `approver.ts:33-53`), `denied_by_runtime`.
- A sum of usages (`addUsage`, `run.ts:66`) carries none of these: who needs them counts over the events.
- `NO_USAGE` (`run.ts:56`) stays the zero of a sum, and a runtime answers its zero turns only for a run whose agent had none: `run-as-job.ts:16` when the runtime threw, and `packages/cli/src/installation/runtimes.ts:45` when there is no such runtime.
  A session that spoke and left no result, and a run cut short with no report of its own, say `notKnown`.

Why a run failed:

- `RunFailed` (`packages/kernel/src/state/events.ts:78`) gains an optional `cause`; an event without one reads as today, and `why` stays the sentence for people.
- The closed set is declared in the kernel's `run.ts`: `blocked`, `wrong_form`, `no_answer`, `cost_limit`, `time_limit`, `stopped`, `runtime_failed`.
- The ending `failed` of a runtime (`packages/application/src/agent/run-contract.ts:168`) and the outcome `failed` of the kernel (`packages/kernel/src/state/commands.ts:29`) carry the same optional `cause`.
- In the trunk today only that ending carries it, declared in `run-contract.ts` with `time_limit` as its one value (`#2314`): the process runtime sets it when the time limit ended the run, whether or not the vendor runtime answered in time, and not on a run that the vendor runtime reports as `postponed` or that was told to stop; `#2036` adds the others.
- The application sets `blocked` and `wrong_form` (`carry-out-run.ts:24-28`); the Claude adapter sets `wrong_form`, `no_answer`, `cost_limit` and `runtime_failed` (`observer.ts:61-72`, `:164`, `:171`); the process runtime sets `time_limit`, `stopped` and `runtime_failed` (`run-as-job.ts:9-28`).
- What the vendor says of why a turn ended is read into `why`, and into a cause only through a table of the adapter: no word of a vendor leaves it.

A refusal by the model:

- It is a fourth ending of a runtime, `refused` (`run-contract.ts:166`), another outcome of a run in the kernel (`commands.ts:27` of the same folder), and one new event, `RunRefused`, with the fields of a run that ended and `why`.
- No attempt is spent: the next try bears the number of the one that was refused.
- The next try starts clean, with no session, on the first rung that changes hands: the rescue, then each contender (`nextRung` of `ladder.ts`); the same hands, the diagnosis and the new plan are not taken for a refusal.
- With no such rung left the stream is parked with a reason of its own, `model_refused`, and boros does not take it up by itself.
- A planning, a review, a diagnosis and a new plan read `refused` as their `failed`, as today.

The Claude adapter:

- One list of the tools that write files, in `constants.ts`: `Edit`, `Write`, `NotebookEdit`; `options.ts:62` and `approver.ts:95` read it.
- One function starts a session that is sent no message, asks it one thing and ends it with all it started, within a time limit, the form `quota.ts:118-152` has; the reading of the quota and the look (`checkup.ts:109-139`) call it.
- The scripts run by hand are in `src/smoke/`, with one shared helper, and every file there is named `smoke*.ts`: `context-probe.ts` becomes `smoke-context.ts`.

The jobs:

- `@boros/jobs` exports one function that answers the folders, at a depth under a root, whose job is starting or running (`packages/jobs/src/jobs-under-way.ts`); runs are at depth 2 and gates at depth 3 (`packages/cli/src/installation/stop.ts:8-10`).
- Each caller keeps what is its own: the process runtime reads a stream and a run from the names, the gates adapter groups gates by round, `stop.ts` ends what it finds.
- What the package creates can be read by the user that runs boros and by nobody else, and `ps` is run as `/bin/ps`, as the git adapter runs it (`packages/adapters/workspace-git/src/workspaces/at-work.ts:13`).
- Two things mark a process as started by a job, also when it left the group of the job: the mark that it carries, and the list that the leader of the job keeps.
  A process is known by its number and its start together, never by its number alone.
- The mark is the random id that each start of a job writes in the file `spawned` of its folder.
  It is handed down in one variable of the environment, `BOROS_JOB_MARKS`: `startJob` sets it whatever environment it is given, and `exec-main.ts` sets it on the command it runs, whose environment is otherwise exactly the one of its spec.
  The agent of a run gets it whatever access the run has, and so do the shell commands it starts: `runtime-claude` hands its agent a closed list of variables (`PASSED_ON`), and this is one of them.
  A command held in the sandbox of `sandbox-srt` gets it too, since the sandbox hands down the environment it is started with.
  No variable of a project takes its place: `runtime-claude` leaves out one of that name, and `exec-main.ts` sets its own last.
  A job started inside another carries the marks of both, with a comma between them, so what it starts belongs to both.
- The list is the file `processes.json` of the folder.
  The process that leads the job looks at the processes of the machine every two seconds (`PROCESS_LOOK_INTERVAL_MS`) and once more right before it leaves its result.
  It writes down the living processes that descend from it or from one already on the list, or that share a group with one of these, and writes the file only when the list changed.
  A look that fails is said in the output of the job, once for as long as the looks go on failing the same way, and never ends or fails the job.
- `livingProcessesOfJob` (`packages/jobs/src/job-processes.ts`) answers the living processes of the job of a folder: the ones that carry its mark, the ones on its list, and what these started, without the process that asks and without the leader.
  It works from the folder alone, after the leader is gone, and a folder of an older boros, with no list and an empty file `spawned`, is no error.
- There are two ways because each misses what the other finds.
  Measured on macOS 27: the system shows the environment of a Node process to its owner and hides it for its own programs, such as `/bin/sh`, `/bin/bash`, `/bin/zsh` and `/bin/sleep`, so a script that left its group cannot be found there by a variable; and any program can be started with an environment of its own.
  The list finds those, and the mark finds what lost its parent between two looks.
- What neither finds, on macOS: a program of the system that left the group and whose parent ended between two looks, or that was started in the moment between the look and the signal that ended its parent.
- What is read of an environment is never written, logged or put in an error, since it holds secrets: only the marks leave the function that reads it.
- A job ends with every process it started, however it ends: with a result, at its time limit, stopped, or with its leader killed.
  Once `waitForJob`, `runCommand`, `stopJob`, `endJobForNow` or `reapJob` has answered for a job that is over, none of the processes that the mark and the list find is left.
- Whoever waits for the job, stops it or asks for what ended jobs left does the ending, never the job: a run may not list the processes of the machine.
  The leader still ends its own group when it exits, after it wrote its result, so no ending loses or changes a result.
- There are two endings, told apart by name.
  The one asked for on purpose ends a living leader with its whole group: `stopJob`, `endJobForNow` and `reapJob`, which `boros stop` calls, and `waitForJob` once the job left its result, since its work is over.
  The one of what a lost job left, `endWhatLostJobLeft`, never signals a living leader, nor anything of its group or its marks: it is the ending inside `waitForJob` for a job judged lost, inside `startJob` before the next start, inside `endProcessesLeftByEndedJobs`, and the one before the temporary folder of a gate or of a run that ended is taken away.
- Each round of the ending of a lost job looks at the leader first, and when the leader is alive the ending stops there and says so (`leader_is_alive`).
  A list of the machine that shows the leader, though the look took it for gone, is believed too.
  Then nothing says that boros ended the leader, the ending is not complete and no record of a lost start is written, so one wrong judgment costs no work.
- `waitForJob` then goes back to waiting and answers with the result that the job leaves, also when the result came while what the job left was being ended.
  `startJob` starts nothing and leaves the folder as it is, so there is still one job in it, and whoever waits gets its result.
  `endProcessesLeftByEndedJobs` passes over the job, as over one under way, and the temporary folder of the job, a gate or a run, is left where it is.
- A job that had not named itself in time and names itself while what it left is being ended is alive from then on, and is waited for.
  Before it names itself, what carries only its mark is ended.
- In an ending on purpose the group goes first, as a whole while the leader lives and one by one after.
  In the other it goes one by one.
  Then the machine is looked at for what is outside the group, and each process found is ended with `SIGKILL`, again and again until a look finds none (`end-outside-group.ts`).
  Its number and its start are read once more right before the signal, so a number that was given to another program is not signalled; neither is the process that does the ending.
- The file `endings.json` of the folder keeps, for each start of the job, known by the id of that start, which processes outside the group were ended and whether the ending is complete.
  They are written down before they are signalled, so an ending cut short and done again counts the same, and what an earlier start left stays when the job starts again.
  An ending that is complete is not done again.
- `countEndedProcessesOfEachStart` answers how many there were, for the starts whose ending is complete.
  What ends with the group is the ordinary end of a job and is not counted.
  A job that never named itself has no group that anyone knows, so all that carries its mark is counted.
- An ending whose processes were signalled and do not end within `REAP_TIMEOUT_MS` fails whoever asked, with the folder and the processes in the message.
  Asked again, it goes on from there, and the result is still in the folder.
  A machine that cannot be listed does not fail it: it looks again, and the time without an answer does not count toward that limit.
- A look at a process says that it is there, with its start, that it is gone, or nothing at all, which is no answer (`NoAnswerAboutProcesses`).
  Without `/proc`, a process is gone only when `ps` ends by itself with exit code 1 and no row, or when its row has the state `Z`.
  With `/proc`, it is gone only when its file `stat` is not there (`ENOENT`, `ESRCH`) or has the state `Z`.
- No answer is everything else: a `ps` that ended well and holds no row for the process, that was cut by its limit (`PROCESS_LIST_TIMEOUT_MS`) whatever came with it, that ended with another exit code or by a signal, or that could not be started, and a file `stat` that cannot be read for another reason.
  When the event loop is held up for longer than the limit, Node cuts a `ps` that had ended well and tells no error and an empty text, so an empty text never means that a process is gone.
  A list of the machine that holds no process, or that was cut, is no answer either, and so is one in `/proc` with a `stat` that may not be read.
- Where a job is, is judged in one place, `packages/jobs/src/where-job-is.ts`, for everyone who asks: `absent` when nothing was started in the folder, `starting` until it names itself, `running`, `ended` with its result, or `lost`.
- A job that named itself and left no result is told `lost` only when two looks say that its process is gone, the second after a pause (`PAUSE_BEFORE_SECOND_LOOK_MS`), and its last sign of life is older than that pause at the second look.
  The pause is longer than two heartbeats, so a job that lives signals within it.
  One wrong look was enough before, and on 2026-12-30 it had 8 living runs ended.
- A look that finds the process, or a last sign of life no older than the pause, starts the count anew: the job is `running`, and whoever waits for it goes on waiting.
  A look with no answer counts neither for nor against, and a result that appears at any moment is the answer.
  So a job that is gone is told lost at the second look, a few seconds after the first.
- A start whose ending is complete was told lost before, so one look is enough for it, with no pause.
  A file `endings.json` that cannot be read says nothing of that, so the job has its two looks, and the other jobs are still listed.
- A job that never named itself was never seen running, and waits for no second look: it is `starting` for `STARTUP_GRACE_MS` and then `lost`, and it is `lost` at once when boros wrote in its folder that its process ended before it named itself.
- `foldersOfJobsUnderWay` and `endProcessesLeftByEndedJobs` look at every folder first and then pause once for all the jobs that were not found.
- No answer never makes a job `lost`, never leads to a signal and writes nothing in the folder of the job.
- Whoever works on the folder of one job looks again without limit, with a pause of `PAUSE_AFTER_NO_ANSWER_MS`: `inspectJob`, `isUnderWay`, `waitForJob`, `runCommand`, `startJob`, `stopJob`, `endJobForNow`, `reapJob`, and what waits to hear the exit of a start.
  So a machine that never lets its processes be listed holds these up for as long as it does, and spends no retry.
- Two give up after `LOOKS_BEFORE_GIVING_UP` looks and fail with why: `startOf`, as other packages ask for it, and the lists of the machine that `endProcessesLeftByEndedJobs` makes.
  The leader of a job does not look again at once: it keeps its list as it was, says why, and looks at its next interval.
- `endProcessesLeftByEndedJobs` (`packages/jobs/src/left-by-ended-jobs.ts`) does this ending for every job that is over at a depth under a root, from the folders alone, since a job goes on when boros dies and may end with nobody waiting for it.
  It lists the groups and the marks of the machine once for all the folders.
  That list is the first look at each job, and it alone says that a job is under way, or that one with a result is over.
  A job with no result that is not on it has its second look, at its own process, after the pause and before anything is signalled or written.
  It ends what a job left as above only when these lists show that it left something, after it looked once more whether that job is starting or running.
  A lost job that left nothing has its leader looked at once more and then its ending noted as complete, so that it costs no pause when it is asked about again.
  It answers, for each start that had processes ended, now or by an earlier ending, the folder, the id of the start and how many there were.
  Before them it answers, for each folder, every record of a lost start that the folder keeps, as told below; when one of the two files cannot be read, the other is still answered.
  A job whose processes do not end, or whose folder cannot be read, is answered with its folder and why, keeps no other from being ended, and is tried again by the next call.
  So is a job that is over and started one under the same root that is still under way: what the inner one started belongs to both, and nothing of a job under way is ended.
  So is a machine that cannot be listed after those few looks, with the root in the place of the folder: what was ended before is still answered.
- `processesEndedAfterJobs`, in the same file, answers the same from the folders under a root alone: it ends nothing and lists nothing of the machine.
- The two adapters put both behind the port `UnderWay`, and `underWayOf` (`packages/cli/src/commands/compose.ts`) joins them in one list.
  The question about the runs under way of one stream (`listRunsUnderWayOfStream`) goes to the process runtime alone, which looks only into the folder of that stream.
  The process runtime answers a run for its own job, and the gates adapter answers a round for each of its gates and probes.
  Both take the record of a lost start as the log takes it, without its keys (`takeLostStartFromJob`), which needs to know whether the text was cut at its start: `isEndOfOutputCut` says so when it fills `LONGEST_OUTPUT_END_BYTES`.
  The text that names a start is the folder under the root and the id of the start, since every start of an older boros has the same empty id.
  A folder whose names are no stream and effect has its processes ended too, and is answered for nobody; what could not be ended is answered with the folder, whatever its names.
- The file `lost.json` of the folder keeps one record for each start that is gone without a result, known by the id of that start: how its process ended, when it was last alive, how long it had run by then, and the end of what it printed (`packages/jobs/src/lost-starts.ts`).
  `lostStartsOfFolder` answers these records in the order in which they were kept, and the last start too when it is lost and has no record yet.
  `findLastStartIfLost` answers only the last start, and nothing when it is not lost or was told to stop: the adapters take the words of a trouble and of a failure from it.
  A job that left a result, or that was told to stop for good by its own mark or by the one it shares, has none.
- How a process ended is an exit code, a signal, `ended_by_boros` or `not_known`.
  The boros that started the job hears the exit and keeps the record at once (`exits-heard.ts`), and whoever looks at the folder in that boros before the exit was heard waits for it.
  When that boros was not there, the record says `not_known`, and nothing is inferred, not even from a code that the job left.
- The leader of a job kills its own group as it exits, itself with it, so its exit is heard as `SIGKILL`.
  Right before, it writes the code in the file `exit.json`, which is read only when that signal was heard.
- Before boros ends a leader that is alive, `endings.json` gets the instant (`leaderEndedAtMs`), so the boros that hears the signal knows that boros sent it, also when another process of boros did.
  A job that says it is alive more than one heartbeat after that instant was not ended then, since that boros died before it signalled.
- The file `start.json` keeps, for the last start, its id, its process, the stop mark it shares and the size that `output.log` had, since that file holds what every start printed.
  The end that is kept is at most `LONGEST_OUTPUT_END_BYTES`, and only those bytes are read.
- What no file shows is left out: a job that never named itself has no sign of life, and the folder of an older boros has no `start.json`, so its lost start is `not_known`, without its output.
- The record is written before the ending is noted as complete and before the next start clears the files, whose id of the start goes after what else is said of it.
  A record that is there is never written again.
  `endProcessesLeftByEndedJobs` writes it too for a job that ended with nobody waiting, but not in a folder whose ending was already complete.
- A folder may be started again while the start before has not named itself and its process lives.
  That start is recorded under its own id once its exit is heard, without the times that its files showed.
- The file `looks.json` of the folder keeps, for each start that named itself and was told lost, known by the id of that start, the looks that led to it, in order: the ones that said that its process is gone, and those without an answer that came since the first of them (`packages/jobs/src/looks-at-job.ts` and `looks-kept.ts`).
  `lost.json` cannot hold them: its record is written as the exit is heard, before the looks are made, and is never written again.
- Each look says when it was made (`lookedAtMs`), how long the answer took by a clock that does not jump (`tookMs`), how old the last sign of life was when it was made (`lastSignOfLifeAgeMs`, left out when there was none), and the answer.
  The answer of `ps` is its exit code or its signal, whether it was cut by its limit, and what it printed, or why it could not be asked; the one of `/proc` is the text of `stat`, or why there is none.
  At most `MOST_LOOKS_KEPT_OF_START` looks are kept of a start, the first and the last that said gone among them, and at most `LONGEST_TEXT_OF_LOOK_CHARS` of each text.
- Only the look at one process is kept, never a list of the machine, since one of them holds the environment of processes.
  So a job that `endProcessesLeftByEndedJobs` judged lost has no word of its first look, which was a list.
- The file is written at the judgment, before anything that the job left is ended and before anyone is told, and only its owner can read it.
  A job judged again before its ending is complete, as by the next boros, has its entry written again; once the ending is complete, an entry that is there stays, and a start that has none gets the one look that was then enough.
- A job found running or with a result, by a look or by its ending, has the entry of that start taken away.
  A `looks.json` that cannot be read or written changes no answer: the job is told as it was judged, without its looks.
- When a gate is asked something else, its folder is emptied but for `endings.json`, `lost.json` and `looks.json` (`emptyFolderButForEndings`), so what was ended and what was lost there is still answered, and why it was judged lost can still be read.

## Decided

| The point                         | What is taken                                                                                                                                                        | Why                                                                                                                 | It rests on                                                                                                               | To change later                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| A refusal in the log              | A new event, `RunRefused`, not a cause of `RunFailed`                                                                                                                | A failed run spends an attempt and a refused one does not: one event, one meaning in the fold, as `RunPostponed` is | Record 0012; `decide-step.ts:26-41`                                                                                       | One-way: an event stays in every log               |
| The names of the new fields       | As listed above                                                                                                                                                      | Three units write, fill and read them                                                                               | `run.ts:43-53`                                                                                                            | One-way once an event holds one                    |
| The causes                        | Seven, and none for "not known": no cause says it                                                                                                                    | The set covers every sentence a failed run has today; `blocked` was 8 of the 11 failures of the log that was read   | The lines named above                                                                                                     | Adding one is cheap; taking one out is one-way     |
| Where a refusal goes              | Straight to the rescue or a contender                                                                                                                                | The same model in the same session refuses again                                                                    | `claude-runtime.ts:106-118`; record 0024                                                                                  | Costly: a rule of the kernel and its property test |
| Who changes the contract of a run | `#2036`, with the kernel: `run-contract.ts` and the four places that read an ending, or the one switch of `askAgent` once `#1979` is in (`docs/design/use-cases.md`) | The adapters import the ending from the application, and `blocked` is set there                                     | `observer.ts:1`; `carry-out-run.ts:21`, `carry-out-planning.ts:69`, `carry-out-review.ts:74`, `carry-out-diagnosis.ts:34` | Cheap                                              |
| A run with no turn                | No count in the adapter: a resumed one starts over once in a new session, one never opened or refused is `postponed`, any other is `failed` and the kernel counts it | A runtime remembers nothing, and both rules exist                                                                   | `claude-runtime.ts:116-117`; `ask-runtime.ts:64-69`                                                                       | Cheap                                              |
| The list of tools                 | The longer one                                                                                                                                                       | `NotebookEdit` writes a file; no session is offered it today, so nothing changes                                    | `approver.ts:24`; `constants.ts:7`, `:16`, `:35`                                                                          | Cheap                                              |
| A limit on silence                | None is built                                                                                                                                                        | Four published numbers disagree, from 120 to 900 seconds, and no stall is on record                                 | Judgment                                                                                                                  | Cheap                                              |
| The chains                        | `#2035`, `#1816` and `#2042` stay one unit each, with steps                                                                                                          | They are the measurement of a request that brings its steps; none ever did                                          | 0 of 60 requests in the log                                                                                               | Cheap                                              |
| The folder of the scripts         | `src/smoke/`, every name starting with `smoke`                                                                                                                       | The mutation gate leaves `**/smoke*.ts` out, so its settings are not edited                                         | `mutation.json:2`                                                                                                         | Cheap                                              |

## What each unit leaves alone

- `#2035` changes no file of the kernel and no field: it changes what is charged and what is put off, and deletes the branch for a limit of turns (`observer.ts:65-66`).
- `#2036` changes no adapter, and gives no cause a rule of its own: only a refusal changes what comes next.
- `#1816`, the adapters' part, ends no session and builds no limit; its first step also changes `packages/cli/src/installation/runtimes.ts:45`.
- `#1816`, the report's part, reads the fields and writes none.
- `#2040` changes nothing that a session is offered; the tests of the adapter pass unchanged.
- `#2042` adds the function and leaves its callers; `#2043` changes the callers and nothing else.
- `#2041` moves files and corrects the places that name them: record 0013, `docs/measurements.md`, `docs/threat-model.md`, `tools/mutation/src/verdict/tests/offer.test.ts:38`; it leaves `mutation.json` as it is.
- `#1834` changes what the agent's shell is given, and nothing else of `constants.ts`.
- Every unit that adds a field or an event adds its own recorded line to the kept log, and edits none that is there.
- The reasons and the sweep of these packages belong to the note `sweep`.

## Out

- A limit on silence, a limit on turns, and a model to fall back on.
- The cost of a run cut by model, and tool calls counted inside a run.
- A cause on a planning, a review or a diagnosis that failed.
- A script that updates boros and refuses while work is under way: no such script is in the repository.

## Not settled

- **Whether a session reports what its sandbox refused.**
  The types of the SDK list the tool calls that were denied (`permission_denials`), which is about tools and not about the sandbox.
  `#1816` counts what the approver refused, which boros decides itself, and what that list holds beyond it; a count for the sandbox is added only when a real session shows where it is said.
- **The ladder that `#2036` meets.**
  `#1847` is not in the trunk and changes how a route is held.
  `#2036` reads the ladder as it is by then; the rule above holds in its words.
- **The names of the fields in two notes.**
  The note `log-and-formats` names the fields of an event that step 1 of `#1922` writes.
  For what a run consumed, this note holds.
- **Whether a model that is gone can be told without spending** (`#2037`).
  A look spends nothing; if no reading can tell, the finding says "not known" and the unit ends there.
- **Whether a request that brings its steps works as well as a plan boros makes.**
  The first chain that runs is read before the others are asked; each step can still be asked alone.
- **One word, `refused`, for two things.**
  Here `refused`, `RunRefused` and `model_refused` mean that the model refused the work; elsewhere `refused` is work that a check or a review refused (`REFUSED` of `resume.ts:12`, `standing` of `docs/design/forge.md`, `stopped` of `docs/design/log-and-formats.md`).
  Meanwhile the names stay; a rename is the owner's, and cheap until `#2036` is in.
- **Line numbers.**
  This note was read against the trunk at `2e09f680`, and its lines were checked again at `1601ecd2`; a line named here may have moved since.

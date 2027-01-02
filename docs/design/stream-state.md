# The state of a stream says each thing once

This group reshapes how the kernel keeps the state of a stream, how each event changes it (the fold, `evolve`) and how it says what the stream waits for.
When all of it is in, each fact of a stream is one field or the answer of one function, a new status, reason or event does not compile until every rule names it, and no code outside the kernel takes a state apart.
Every log that exists folds to the same state as before.

## The work

In the order they are asked; each waits for this note unless its line says otherwise.

- `#1896` this note; T0, by hand.
- `#1947` the rescue starts a session of its own when its model is another; T2; waits for nothing, and not for this note.
- `#1962` the kernel exports which streams are unfinished and which routes a policy has; T3, since it changes the kernel (`policy/routing.ts` and `index.ts`); waits for nothing, and not for this note.
- `#1830`, its part in the kernel: a cancel parks at once a stream that only waits out a hold; T2; after the queued stream on a limit of one model (`#1847`); not for this note.
- `#1944` one function says what a stream waits for; T2; after the first operator of the mutation gate (`#1927`) and the net of the kernel (`#1935`); **pivot of `effects.ts`**.
- `#1945` one word says which workspace a run gets; T2; after the kept log (`#1921`) and `#1935`.
- `#1946` whose hands a step is in is one field, and the ladder is folded once; T3, since it changes `policy/policy.ts`; after `#1945`.
- `#1948` the fields of a step and of a climb are reset as one; T2; after `#1946` and `#1947`.
- `#1950` each closed list has one table; T2; after `#1944`.
- `#1949` four functions answer for a state; T2; after `#1944`, `#1948` and `#1935`; **pivot of `state.ts`**.
- `#1953` the report, the evidence and the history read the kernel's fold of the ladder; T2; after `#1946` and `#1943`.
- `#1961` the application, the card and the command line probe no state; T2; after `#1949`, `#1958` and `#1960`.
- `#1951` the decision and the fold are cut in parts; T2; after `#1949`, `#1950` and `#1922`; **last on `evolve.ts`, on purpose**.
- `#1963` work that is put off waits in one way; T2, later; after `#1951`, `#1830` and the sweeps of the kernel and the application (`#1829`).

On `evolve.ts` the order is `#1944` and `#1945`, either first, then `#1946`, `#1948`, `#1950`, `#1949`, `#1951`; `#1847` and `#1947` go before all of them.
At most one unit is open on each of `effects.ts`, `evolve.ts`, `state.ts` and `resume.ts`.

## The shape when it is done

Paths are under `packages/kernel/src` unless they name a package.
The five families of events, which `#1922` declares and `#1951`, `#1943` and `#1995` cut by:

| Family   | Type            | Events                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| planning | `PlanningEvent` | `StreamOpened`, `PlanningStarted`, `PlanningFailed`, `PlanningPostponed`, `StreamPlanned`, `StreamDivided`                                                                                                                                                                                                                                                                                                                                                                          |
| step     | `StepEvent`     | `RunStarted`, `RunSucceeded`, `RunFailed`, `RunWithoutTurn`, `RunOutOfReach`, `RunPastLimit`, `RunBlockedOutside`, `SetupCouldNotRun`, `RunPostponed`, `StreamGivingPlace`, `PlaceGiven`, `PlaceTakenAgain`, `RequestCalledInvalid`, `ChecksAwaited`, `ChecksSent`, `ChecksToldStuck`, `StuckChecksWentOn`, `GatesPassed`, `GatesFailed`, `ShortMendOpened`, `MendWent`, `GatesAskedAgain`, `GatesCouldNotRun`, `StepRetryGranted`, `StepSealed`, `ProcessesEnded`, `WorkStartLost` |
| ladder   | `LadderEvent`   | `DiagnosisStarted`, `StepDiagnosed`, `DiagnosisFailed`, `DiagnosisPostponed`, `ReplanningStarted`, `StreamReplanned`, `ReplanningFailed`, `ReplanningPostponed`, `AnalystAsked`, `AnalystSaidGoOn`, `AnalystSaidReplan`, `AnalystSaidEnd`, `AnalystFailed`, `AnalystPostponed`, `AnalystAskedAtLadderEnd`, `AnalystSaidGoOnAtLadderEnd`, `AnalystSaidStopAtLadderEnd`                                                                                                               |
| change   | `ChangeEvent`   | `ChangeAssessed`, `ReviewPassed`, `ReviewRejected`, `ReviewFailed`, `ReviewPostponed`, `EntryGatesAwaited`, `OwedRoundAwaited`, `StreamRebased`, `StreamMerged`, `ChangeRecorded`, `TrunkCompared`, `StepRunForTrunkGranted`                                                                                                                                                                                                                                                        |
| steering | `SteeringEvent` | `StreamStopping`, `WorkStopped`, `StreamParked`, `StreamResumed`, `StreamAuthorized`, `AuthorizationHeld`, `AfterReplaced`, `UrgencySaid`, `UrgencyTakenBack`                                                                                                                                                                                                                                                                                                                       |

- The five are the lists that `StreamEventSchema` (`state/events.ts:273`) is built from, so their union is every event; a new event goes in one of them: `RunRefused` (`#2036`) in `step`.
  `LadderEvent` is the set of today's `RungEvent` (`evolve/evolve-ladder.ts:12`), which `#1951` removes, and the nine events of the analyst, which is asked about a stream past its forecast or about a step that used every rung of the ladder, and which `evolve/evolve-analyst.ts` folds.

A run (`#1945`): `ExecuteRun` (`effects/effects.ts:50`) carries these in place of `continues`.

```ts
workspace: "clean" | "as_left" | "on_trunk";
session?: string; // never with "clean", nor for a rescue of another model (evolve/evolve.ts:161)
earlier?: // what the earlier runs of the step left; absent for its first run
  | { kind: "in_folder"; feedback: Feedback } // their work is in the folder, and this was said of it
  | { kind: "put_aside"; failure?: Feedback } // their work was put aside; a contender is told no failure
  | { kind: "cut_short"; following?: /* one of the two above */ } // the last run was cut short, and this one goes on from it
  | { kind: "fault_outside"; why: string; following?: /* one of the first two */ }; // the last run said that what stops it is outside its folder, and this one goes on from it
```

- `earlier` is not named `before`: `before` is a list of a review (`docs/design/agent-texts.md`).
- `Progress` keeps the same facts in one field, `left`, in place of `session`, `feedback`, `interrupted`, `faultOutside` and `startsClean` (`state/progress.ts:38-42`, `:54`): `in_folder` with a session and a feedback when there is one, `put_aside` with the failure, or `cut_short` or `fault_outside` with a session and what came before.
- The application opens the workspace by a switch over `workspace` and writes the brief from `earlier`: `openWorkspaceAsAsked` of `application/src/runs/open-workspace-of-run.ts` and `application/src/briefs/brief.ts:175-192` read no `clean`, no `interrupted` and no `faultOutside`.
- **Hands** (`#1946`): `Hands` is `{ kind: "own" } | { kind: "rescue" } | { kind: "contender"; place: number }`, in place of the pair at `policy/policy.ts:305` and of `rescued` and `contender` in `Progress`.
- `StepRetryGranted` keeps `rescue`, `contender`, `clean` and `newSession` on disk (`state/events.ts:93-104`); `grantedRung(event)` in `retry/ladder.ts` reads them into a `Rung` (`:47-53`) of kind `retry`, `rescue` or `compete`, is exported, and is their only reader.
- **The ladder** (`#1946`, `#1953`): `climbsOf(events: readonly StreamEvent[])`, in the kernel, is its one fold and answers what `Climbs` answers today (`application/src/reports/report-ladder.ts:49-120`); the report, the evidence (`application/src/improve/evidence-ladder.ts:14-57`) and the history (`cli/src/history/history.ts:135-142`) read it, and no second type is named `Climb`.
- **The progress** (`#1948`): `Progress` stays flat and is three types joined: of the stream (`intent`, `plan`, `assumptions`, `step`, `spentMicroUsd`, `flaked`, `allSealed`, `ask`), of the step (`attempt`, `left`, `diagnosis`) and of the climb (`hands`, `replans`, `reviewRound`).
- The last two have one constant each for "not started yet": "the next step starts clean" spreads the constant of the step (`evolve/evolve.ts:40-51` today), and the names of a group are written once, where `progressOf` (`state/progress.ts:74`) picks them.
- **What a stream waits for** (`#1944`): `wantedBy(state): Wanted[]` in `effects/effects.ts` names every status and has no `default`; `effectsAfter` asks it when the last event of a decision numbers a new ask, and that list keeps its one home (`evolve/evolve.ts:287-306`); `wantedAfter`, `asBefore`, the export of `effectsOf` and the table of `effects/tests/effects-properties.test.ts` go.
- **One table for each closed list** (`#1950`), typed `Record<Member, ...>` as `WHY_PARKED` is (`application/src/merge/change-record.ts:132-143`): the statuses (the four sets of `state/state.ts:157-188`), the reasons to park (`REFUSED` and `OUT_OF_TRIES` of `retry/resume.ts:12-24`, and `PASSING` of `scheduling/revisit.ts:13`), the events (`ASKS`, and `PROGRESS` of `scheduling/revisit.ts:27`).
- **Cut in parts** (`#1951`): the fold has one file for each family, named as the files of the decision are: `evolve-planning.ts`, `evolve-step.ts`, `evolve-ladder.ts`, `evolve-change.ts`, `evolve-steering.ts`; `evolve-gates.ts` stays beside `evolve-step.ts`, which hands it the events of the gates.
- `evolve.ts` keeps `evolve`, the numbering of the ask, and a switch that names the events of some families and hands the rest on, so the compiler still asks about a new event.
- `decide` (`decide/decide.ts:58-111`) switches over commands, so it is cut by who sends one: a report, a request that opens a stream, an order of the owner, the work (`StartWork`, and `AfterEnded` of `docs/design/stream-order.md`), a record.
- **One way to wait** (`#1963`): a review, a diagnosis or a new plan that is put off goes to a state that waits for a start, as a run and a planning do, and `notBefore` leaves `DiagnoseStep`, `ReplanWork` and `ReviewChange` (`effects/effects.ts:39`, `effects/effects-review.ts:52`); a clash with no try left parks as `conflict` (`retry/ladder.ts:24-27`).

Four functions (`#1949`, `#1961`), in `state/state.ts` and exported by the kernel:

| Function                                   | Answers                                                                | Replaces the probe at                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `askOf(state): number \| undefined`        | the number of the ask a stream waits on                                | `decide/decide.ts:28`, `effects/effects.ts:246`, `evolve/evolve.ts:314`, `testing/walk.ts:83` and `:172`, `application/src/service/run.ts:84` |
| `holdOf(state): Hold \| undefined`         | the runtime it waits for                                               | `scheduling/schedule.ts:18`, `application/src/service/run.ts:181`, `api/src/views.ts:86`                                                      |
| `headOf(state): CommitId \| undefined`     | the commit its change is judged by, also where a parked stream stopped | `decide/decide-steering.ts:88`, `evolve/evolve-steering.ts:81`, `api/src/views.ts:94`, `cli/src/commands/orders.ts:32`                        |
| `progressIn(state): Progress \| undefined` | where it is in its plan                                                | `api/src/views.ts:81`                                                                                                                         |

- The walk's own `askOf` (`testing/walk.ts:82`) and the private `holdOf` of `scheduling/schedule.ts:16` go; `StateIn` is declared once, in `state/state.ts`, and its copies at `state/decision.ts:36`, `state/evolution.ts:7` and `effects/effects-ladder.ts:8` go.
- A state with a plan is at a step of that plan: the fold answers `inconsistent` for an event that would leave it outside, so the checks at `effects/effects.ts:139-140`, `:163-164` and the slice of `effects/effects-ladder.ts:22` go.

## Decided

| The point                                   | What is taken                                                                                                                                                                                                | Why                                                                                                                                              | It rests on                                                                                          | To change later                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| The event of a granted retry                | Its four fields stay as they are, and one function reads them                                                                                                                                                | Every shape an old program wrote stays readable                                                                                                  | `state/events.ts:93-104`; the owner's decision that the log of an installation is permanent          | One-way                                           |
| An `ExecuteRun` written before              | The reader of stored rows (`docs/design/log-and-formats.md`) gives it `workspace` and `earlier` from `continues`, as stated in `application/src/runs/open-workspace-of-run.ts`, and it has its recorded line | An effect may be pending when a boros is replaced by a newer one                                                                                 | `adapters/store-sqlite/src/rows.ts:74-87` parses each pending effect                                 | Costly once an effect in the new shape is written |
| The three words                             | `clean`, `as_left`, `on_trunk`, with an underscore                                                                                                                                                           | Every value of two words in the kernel is written so                                                                                             | `plan/plan.ts:110-121`, `plan/run.ts:114-120`                                                        | Costly: the same reader, once written             |
| A clash with no try left                    | It parks as `conflict`, and the value stays in the schema                                                                                                                                                    | The same case with no clash of lines has a reason of its own, and two places infer this one today                                                | `retry/ladder.ts:24-27`; `retry/resume.ts:122-124`; `application/src/merge/change-record.ts:159-162` | Cheap: an old log is still read by the rule       |
| `Progress`                                  | Flat, three types joined, not three records inside it                                                                                                                                                        | The card and the status line read `step`, `attempt` and `reviewRound` by name, and `#1948` is a unit of the kernel alone                         | `api/src/views.ts:81-82`, `cli/src/commands/commands.ts:130-149`                                     | Cheap: a state is never stored                    |
| A contender that the policy no longer names | The rescue when the policy names one, else the usual route                                                                                                                                                   | `Hands` no longer says whether the rescue came first; the answer differs from today's only when a policy gained a rescue and lost that contender | `policy/policy.ts:311-316`                                                                           | Cheap                                             |
| `#1947`                                     | Before `#1945`, and alone                                                                                                                                                                                    | It changes what boros does and may be undone by a measurement; `#1945` must show that it changes nothing                                         | The walk (`testing/walk.ts`) passes unchanged for `#1945`                                            | Cheap                                             |
| `#1944`, `#1950`, `#1949`                   | Three requests, in a row                                                                                                                                                                                     | Each has its own check, and `#1949` waits for `#1948`; they are one half of a comparison of two ways to ask                                      | Judgment                                                                                             | Cheap                                             |

## What each unit leaves alone

- Only `#1945` and `#1963` change a shape on disk, an effect each: each adds its recorded line to the kept log and edits none.
- `#1963` also changes what the three events that put off a review, a diagnosis or a new plan fold to; every kept stream still ends in the status it ended in.
- After every other unit the kept log and the walk pass unchanged; a unit that must edit the walk says why in its change, and a test written for these units goes through `decide`, `evolve` and `effectsAfter`, never through a function exported for it.
- `#1944` leaves the content of every effect as it is; `#1950` moves each list into a table and changes no member of it.
- `#1945` leaves `rescued`, `contender` and the event of a retry to `#1946`, and keeps what `#1947` made of a session: the ladder, which has the policy, decides that the model is another, and the event says so in `newSession`.
- `#1946` leaves the report, the evidence and the history to `#1953`; `#1948` renames no field that code outside the kernel reads.
- `#1949` replaces the probes of the kernel and of its testing support; the others are `#1961`'s, also the one of the command line, which no issue names.
- `#1951` moves lines and changes none, and is asked when no other unit is open on `evolve.ts`.
- `#1830` changes what a cancel and the scheduler make of a stream at work that carries a hold; `#1963` later removes that kind of state and keeps what `#1830` fixed.

## Out

- A status of its own for "judged, and the next rung not said yet"; a version on an event, or any rewriting of a log.
- Any change to the order of the rungs or to what a rung does, but `#1947`.
- The sentence of an event, the report and the card: `docs/design/api.md` and `docs/design/readings.md`.
- The order between streams: `docs/design/stream-order.md`.

## Not settled

- **Whether `#1944` and `#1950` become one request of two steps.**
  It is the owner's to say: half of the comparison is given up, and since the line of 2026-12-24 no word of the owner is saved; meanwhile they are asked as two.
- **The kinds of `left`.**
  They were worked out by reading the fold, not by running it; if the walk reaches a state that the three kinds cannot hold, `#1945` adds a kind, says so in its change, and does not go back to flags.

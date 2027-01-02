# The loop takes up what is due while other work goes on, and boros reads the trunk after a change entered

This group changes the loop that does the work, the tests that reach past it, and what boros knows of the trunk once a change is in.
When all of it is in, a stream that is due is taken up when it is due, a pass that failed does not start again what is still going on, the tests of the loop and of the kernel go through their interfaces, and a trunk that reads red is told.

## The work

- `#1997` the loop takes up a stream that is due while other work is under way, and a pass that failed does not forget what is under way; T2; **first in `run.ts`**.
- `#1998` the tests of the loop go through the loop, and eight names are not exported for them; T2; after `#1997` and `#1979`.
- `#1999` the tests of the kernel go through its interface, and three names are not exported for them; T3; after `#1944` and `#1946`, which rewrite the same tests.
- `#2000` boros reads the trunk after a change entered; T2; no order; it brings `standing` by itself, since `#1842` of the note `forge` was built without it.
- `#2001` a change that was undone says why it got in, and the report counts what was touched again; T2; after `#2000`.
- Later, each in a note of its own or as its open issue is written: `#2002` a stream that undoes a change, `#2004` a sample of changes nobody read, `#2005` the reading after a clash, `#1824` an outage of the forge, `#1825` a gate that ran out of time.

## The shape when it is done

A file named without a folder is in `packages/application/src/` or one of its folders; `schedule.ts`, `glob.ts`, `ladder.ts` and `effects.ts` are of the kernel, `checks.ts` of the forge adapter.

A pass of the loop (`#1997`).

- A pass of `runUntilIdle` (`run.ts:140`) reads the open streams once, with `readOpenStreams` (`open-streams.ts`), in one transaction.
- That one list is handed to `releaseStranded`, to `revisitStopped` and to the starts, in that order.
- Today each of the three reads every open stream by itself, and the first runs before the loop only (`run.ts:191`).
- The list may be out of date for the starts once a rule recorded a command; that is safe, since the kernel decides each command on the state that the store holds, so a list that is out of date can start too little and never wrongly.
- A pass in which a rule recorded a command is followed by one more pass before the loop may end.
- The two rules say what they said, `isInFlight` and `revisitAt` do not change: only when they run does.
- What is under way belongs to whoever outlives a pass: `workUntilTold` (`front.ts:305`) makes that record once and hands it to each call of `runUntilIdle`, which makes its own when it is handed none (`run.ts:143`).
- `nextWake` (`run.ts:170`) stays as the trunk has it: it takes the instant before the pass, so an instant that came while the work looked elsewhere is answered.

The tests of the loop (`#1998`).

- `FakeWorld` gains one hold, in a file of its own under `testing/`, since `world.ts` holds 319 lines.
- A test names a piece of work (a run, a review or a round of gates of a stream) and gets back two things: a promise that settles when that work has started, and a way to let it end.
- `onRun`, `onPropose`, `onInterview`, `onDiagnose` and `onReplan` may already take their time (`testing/world.ts:234`); `onReview` and `onGates` answer at once (`:88`, `:112`), and the hold is for them.
- No test calls `dispatch`, `releaseStranded`, `revisitStopped` or `startReadyStreams`: a test moves the clock, lets go of a hold, and reads the log.
- Eight names lose `export`: `startReadyStreams`, `releaseStranded`, `revisitStopped` (`run.ts`), `outlineOf` (`outline.ts`, and its line in `index.ts`), `closingOf`, `offeredBranchOf` (`change-record.ts`), `planOf` (`carry-out-planning.ts`), `isProposing` (`work.ts`).

The tests of the kernel (`#1999`).

- Three names lose `export`: `holdsOf`, `matchesGlob`, `nextRung`; each is used by its own file and by tests, and by nothing else; the export of `effectsOf` is `#1944`'s (`docs/design/stream-state.md`).
- `holdsOf` is tested through `nextRelease` and `selectStartable` (`schedule.ts:43`, `:57`), `nextRung` through `takeNextRung` (`ladder.ts:106`), `matchesGlob` through the function that calls it (`glob.ts:27`).
- No property computes what it expects with the function it tests.

Reading the trunk (`#2000`).

- It is for a project that names `checks`, and runs when boros starts and every hour, beside the looks for a daily reading (`packages/cli/src/service/daily-readings.ts`).
- It asks `standing` (`docs/design/forge.md`) of the commit of each `StreamMerged` of the last day, the newest first, and keeps nothing between two looks.
- Red is red twice: the forge lists two runs of one check on that commit, and both refused.
- The count is read at the forge, as `judge` already counts the runs of a check (`checks.ts:188`).
- At a first refusal boros asks the forge to run that check once more, and says nothing yet.
- A commit is unread, and neither green nor red, when its checks have not ended, when a run was cancelled, or when the forge could not be asked.
- When the forge lists no check for any commit that was read, the checks of the project do not run on its trunk: that is said once, and nothing more is asked.
- A red reading is told through `Troubles`, about the trunk of the project, for as long as the newest commit that was read is red; it names the commit, the stream that put it there and the check.
- The stream `trunk-read` was let in by the owner on 2026-12-24 before this note was followed: it records a reading as four events of the merged stream (`TrunkPassed`, `TrunkFailed`, `TrunkAskedAgain`, `TrunkUnread`) and a command `ReportTrunk`.
- Those shapes are kept for ever, as every shape of the log is; this note follows them, and no second way of keeping a reading is built.
- What is left of this part is `standing` and the trouble while the trunk is red, in a unit after `trunk-read`.

The fact of a change that was undone (`#2001`).

- It is one fact of a kind of its own in `evidence.ts`, made from events that exist; whether the reader was the model that wrote is read from the routes of `RunStarted` and of `ChangeAssessed`.
- The report keeps two numbers apart, streams that were undone and streams whose files a later stream changed within two days, and names the second a clue.

## Decided

| The point                          | What is taken                                                                                                               | Why                                                                                                                                   | What it rests on             | What it costs to change later                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------- |
| How a reading of the trunk is kept | As the four events and the command that `trunk-read` brought, on the merged stream; and as a trouble while the trunk is red | The owner let `trunk-read` in; its shapes are in the log for ever                                                                     | `trunk.ts`; `events.ts`      | one-way: done                                       |
| What "red twice" is                | Two refusing runs of one check on one commit, counted at the forge                                                          | It keeps nothing between looks; of 16 refusals that were asked again, 5 passed the second time, all of them of the whole verification | `checks.ts:188`, `:207`      | cheap                                               |
| How the reading asks the forge     | The new answer `standing` of the port, and a way to ask for one more run; `judge` is not used, since it waits               | A look that waits would hold the hour it runs in                                                                                      | `remote-checks.ts:21`        | costly: a port, its suite, the fake and the adapter |
| One reading a pass                 | One list, one transaction, the rules first, the starts last, and one more pass after a rule acted                           | Three readings of every open stream a pass is three times the cost of what a pass does most                                           | `run.ts:60`, `:80`, `:113`   | cheap                                               |
| Who holds what is under way        | The caller that outlives a pass                                                                                             | A pass that failed leaves its effects going, and the next call starts with nothing                                                    | `run.ts:143`; `front.ts:317` | cheap                                               |
| How a test stops work              | One hold of the fake world                                                                                                  | A test that dispatches by hand does not go through the loop, which is where a mistake would be                                        | `testing/world.ts:234`       | cheap                                               |
| The later work on the trunk        | A note of its own when it is taken up, not this one                                                                         | Undoing rests on how often the trunk reads red, which nobody has measured, and two of those units change the kernel                   | judgment                     | cheap                                               |

## What each unit leaves alone

- `#1997` changes when the two rules run, not the rules; it leaves `nextWake` and the pauses between the tries of an effect (`dispatch.ts:211`).
- `#1998` changes no behavior, and leaves the use cases that `#1979` folds.
- `#1999` changes tests and three `export` words; the two assertions of the properties of the ladder that pass for a wrong program are tightened here and nowhere else.
- `#2000` is done as the stream `trunk-read`; what it left out (`standing`, the trouble while red) is a unit after it, which adds no event.
- `#2001` adds a fact and two numbers, after the numbers of the note `operation` in `evidence.ts` and `report.ts`.
- `#2005`, later: the frame of its brief is one more value of `reading` (`docs/design/agent-texts.md`), and the commit that was approved is in the log, as the `head` of the `ChangeAssessed` before the `ReviewPassed`.
- The check that an export is used by code is `#2082`; a check that did not judge is `docs/design/forge.md`.

## Out

- Undoing a change: later, in a note of its own.
- Asking the trunk before a stream is blamed (`#1821`): in, as "A trunk that a check refuses by itself" of `docs/architecture.md` says.
- Forbidding every entry while the trunk is red (`#2003`): not done, and not left for later.
  The checks judge a change on top of the trunk, so a broken trunk already refuses it, and a rule that kept everything out would keep out the change that mends it.
- A batch of streams that enters together: it was taken later, outside this group, and `docs/design/forge.md` says why.
- A new event or a new command for anything in this group beyond what `trunk-read` brought.
- One way to wait in place of the holds, the pauses and the revisits: `#1963`, in `docs/design/stream-state.md`.

## Not settled

- Where the owner sees a red trunk besides the error output: `#2000` says "in the summary", and the summary says of each entry how the trunk read after it, and, of a trunk that turned red by another way, only the check that refuses it while streams wait for it; what else is read of it is a trouble meanwhile, kept and shown with the open troubles since `#1851`, by `boros service status` and `GET /v1/service`, while `boros status` shows it on its own line.
- How many commits a look should read, since nobody counted how many enter in a day with every place taken; meanwhile the unit names the number as a constant, with its reason.
- Whether `#2005` needs the kernel at all, since the rounds a change gets after a clash are the kernel's (`ON_A_MOVED_TRUNK` in `evolve.ts`) and the frame is the application's; either way it is expected at T2, since the line of 2026-12-24 leaves `evolve.ts` to boros, and the unit finds out first.

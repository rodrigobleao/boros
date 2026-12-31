# A request may say which streams it comes after, and a stream that waits is parked when one of them will not reach the trunk

This group gives the kernel one edge between streams, "after X", for an accepted interview whose units have an order and for the order of this backlog.
When it is in, a stream that names another is not planned and does not start before the other is in the trunk, and when the other ends anywhere else the stream that waits is parked at that moment and said like any stream that is over.
It changes the events and the commands of the kernel, so it waits for the owner's word.

## The work

- `#1912` this note; T0, by hand.
- The submitter, by hand, outside the repository, with no issue: it submits the units in order and keeps the locks of the hot files until the edge exists, and keeps the locks after it.
- `#2109` a request may name the streams it comes after, with the way out; T3; after the kept log (`#1921`), the optional fields (`#1922`) and this note, and after the queued stream on a limit of one model (`#1847`), which rewrites `selectStartable`; **third on `events.ts`, after `#1847` and `#1922`**.
- It meets `run.ts` after `#1997` of the note `work-loop-and-trunk`, which makes one reading of the open streams for each pass, and adds to the starts as that unit leaves them.
- `#2110` of the note `interview` comes after it: accepting opens the units of an answer with their edges.
- `#2304` a stream that waited is taken up again by itself once no stream it names is parked; T3; after `#2109`.

## The shape when it is done

A file named without a folder is in `packages/kernel/src/`; `front.ts`, `request.ts` and `run.ts` are of the application.

What it means.

- A stream that names X in `after` does not start, so it is not planned, before X is merged.
- It holds no place meanwhile: it is `queued` or `ready`, as any stream that waits for a start, and the oldest that may start still go first.
- X stands in one of three ways: in the trunk; still on its way, which is unfinished, or parked for a reason that boros takes up again by itself while it still will (`revisitAt`, `scheduling/revisit.ts:74`); or ended elsewhere, which is any other park, a cancel, a change above what its request lets in, and a log that cannot be read.
- When one X has ended elsewhere, the stream that waits is parked in the same pass.
- The pass that finds that no X has ended elsewhere any more takes it up again by itself: it waits as it did, with nothing spent, and a line of streams, each after the one before, is taken up in one pass.
- The edge holds until the first start of the stream: the work reads it only for a stream whose log holds no `PlanningStarted` and no `RunStarted`.
- No file, no list of paths and no split comes with it: what a stream may write is the same with or without an edge.

Where it is written.

- `WorkRequestSchema` (`front.ts:43`) gains `after`: one to eight stream names, none twice; `MAX_AFTER_STREAMS` is a constant of the kernel, eight because an accepted answer opens at most eight units.
- It gains `replaces` too: the name of one stream that was cancelled and that the request asks again under a new name; the first event of the new stream holds it, and it is not `corrects`, which has another meaning.
- `OpenStream` and `PlanStream` (`state/commands.ts:115-127`) and their first events, `StreamOpened` and `StreamPlanned` (`state/events.ts:41-70`), gain the optional `after`, and `decide` copies it as it copies `autonomy` (`decide/decide.ts:62-77`).
- A `StreamPlanned` that a planner wrote never carries it: a stream that boros plans says it on `StreamOpened`.
- They gain the optional `replaces` by the same rules, and no part of a divided stream carries it; it only records what the request said, and no rule of a stream reads it.
- `StreamParked` gains an optional `cameAfter`, the X that ended elsewhere, present only with the new reason `after_ended` of `ParkReasonSchema` (`plan/plan.ts:110`).
- `StreamParked` gains an optional `chainRoot` too, beside `cameAfter`: the first stream of the chain, which ended for a reason of its own, when X is itself parked as `after_ended`; it is absent when X is that stream, and in every park written before the field.
- The new command `AfterEnded { cameAfter, how, chainRoot }`, where `how` is `parked`, `cancelled`, `above_tier` or `unreadable`, comes from the work as `StartWork` does; it is accepted in `queued`, in `ready` and in a park as `after_ended`, and decides one `StreamParked` whose detail names X and how it ended; `chainRoot` is optional and holds the name of the first of the chain and how that one ended, which the detail says as well when it is not X.
- The fold takes a second park as `after_ended` on top of the first: only the detail changes, and where the stream stopped stays (`evolve/evolve-steering.ts`).
- The parked state keeps no `cameAfter`, and `after_ended` is a reason that does not pass and is neither refused work nor out of tries (`retry/resume.ts:12-24`), so a resumed stream goes back to wait as it was.

Who reads it.

- `scheduling/after.ts` holds `waitOf(named)`, from the named streams, each with its state and whether boros takes it up again by itself, to `free`, `waits` with the names, or `ended` with the first that ended and how.
- `StreamSnapshot` (`scheduling/schedule.ts:7`) gains the optional `after`, those named streams; `selectStartable` takes only a stream whose wait is `free` or that has none.
- The starts of a pass (`run.ts:58`) read the edge from the first event of each stream that waits for a start, with each `AfterReplaced` of its log applied in order (`streamsNamedUntilFirstStart` of `packages/application/src/requests/after.ts`), whose history the pass already holds (`run.ts:48-55`), and the log of each named stream that is not among the open ones, with `logOf`.
- A wait that is `ended` becomes `AfterEnded` in the same transaction as the starts.
- A wait that is not, of a stream parked as `after_ended`, becomes a `ResumeStream` of the system there: such a stream stays open for that (`scheduling/open.ts`), and that resume does not count as a revisit (`scheduling/revisit.ts`).
- A wait that is `ended`, of a stream parked as `after_ended` already, becomes `AfterEnded` only when the stream that the last `StreamParked` of its log names is no longer ended or no longer one of its names, or when the first of the chain is another than that park says (`packages/application/src/requests/after.ts`): a pass runs again and again, and the rules do not compare the names with those of the park before.
- The first of the chain is found from the logs: while a stream is parked as `after_ended`, the next to look at is the `cameAfter` of its last park, so parks with no `chainRoot` lead there too; a pass looks at each stream after the ones it names, so a whole chain settles in one.
- That order is the one of the edges and not the one in which the streams were created, since a name that was replaced may be of a younger stream; the starts still go by age.
- The name of a stream that was divided is read as its last part, `findLastPartOfDivided`, wherever a name is read: `readStreamBehindName` of `packages/application/src/log/named-streams.ts` reads the log of the stream named and, when it was divided, that of its last part.
- So the pass that starts, parks and takes up streams, the order of its edges, the wake and the search for the first of a chain see the last part, whether the stream was named before or after the division, and a park names the last part in `cameAfter`; a stream that names both waits on one.
- No event is written on the stream that waits when the one it names is divided.
- The parts of a divided stream come after each other by the same `after`, so the end of one short of the trunk parks the ones after it, and whoever waits on the last, by the rules above.
- An old log has no `after`: every stream that exists comes after nothing and starts as today.
- The new command `ReplaceAfter { replaced, replacement }` gives a stream that waits another name in the place of one in its `after`, and decides one `AfterReplaced` with the same two fields; it is accepted in `queued`, in `ready` and in a park as `after_ended`, as `AfterEnded` is, and changes nothing of the state.
- It is an event of its own and not a field of an old one, because it changes what the stream does next.
- A request that says `replaces` gives it, in the name of whoever asked and in the transaction that records the request, to every stream of the project that has not started, names the stream replaced and is `queued`, `ready` or parked as `after_ended` (`packages/application/src/requests/open-request.ts`).
- When the stream replaced is the last part of a divided one, a stream that names the divided one is told too, with that name as `replaced`, since that is the name its log holds.

What is refused, at the request, in the transaction that records it (`recordRequest` of `front.ts`, which hands the names to `packages/application/src/requests/open-request.ts`).

- A name that is not a stream of the same project is refused, with the name: one of another project and one of no stream get the same answer, so a request learns nothing of another project.
- So is the name of the stream that the request opens: it does not exist yet.
- So is a stream in `replaces` that is no stream of the project, and one of the project that is neither cancelled nor told to stop, each with its own answer: moving away those that wait on a stream still at work would let two streams do the same work unseen.
- Requests without `replaces` build no cycle, so no check looks for one there: a request names only streams that exist when it opens its stream.
- One with `replaces` could, since its stream may come after the very streams that will wait on it, and the rules of a stream see no other: it is refused when a stream of its `after` is the one replaced or reaches it through the names that the streams not yet started wait on now (`findNameInAfterReachingReplaced`, `plan/after.ts`), and the answer names that stream of `after`.
- A stream that was divided counts there as one that waits on its last part, so the check goes through its parts to what the first of them comes after.
- The names of a stream that was cancelled before it started count there too, though it is not moved itself: its owner may take it up again, and it would then wait in the circle.
- The same request sent again under its key is a duplicate before any of this is looked at, so what became of the replaced stream meanwhile changes nothing.
- A pass over a cycle ends all the same, and its streams wait, or stay parked, until one of them is given another name.
- Accepting an interview opens its units in one transaction in the order of their edges, so each name exists by the time a unit names it.
- A stream that already ended elsewhere may be named: the next pass parks the new stream, by the same rule.
- The inbox of issues and the requests boros makes for itself say no `after` and no `replaces`.

How a stream that waits is shown.

- The card gains `after`, as the request said it; its phase is `waiting`, as for any stream that is `queued` or `ready` (`docs/design/api.md`).
- `boros status` says `waiting for <names> to enter the trunk` in place of what it says of a `queued` or `ready` stream today (`packages/cli/src/commands/commands.ts:130-143`), for the names that are not merged.
- A stream parked for `after_ended` is told like every end: in the `stopped` list of `boros summary` with its reason and detail (`packages/application/src/reports/summary.ts:52`), in its notice, and in `boros status`.
- The tables of every park reason gain the new one, which the compiler asks for: `WHY_PARKED` (`packages/application/src/merge/change-record.ts:132`) and the words of each `ParkReason` that `#2046` moves into the application (`docs/design/api.md`).

## Decided

| The point                                   | What is taken                                                                             | Why                                                                                                                      | What it rests on                                                      | What it costs to change later                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Where the edge is written                   | `after` on the two commands that open a stream and on their first events                  | The first event says how a stream was opened, and the log is the truth                                                   | `state/events.ts:41-70`; record 0002                                  | One-way                                                                |
| How the way out is written                  | `StreamParked` with `after_ended` and `cameAfter`, decided on `AfterEnded`                | An end is a park with a reason, told as every end; the name of X as data lets a later release find the stream            | `plan/plan.ts:110`; record 0017, its amendment                        | One-way                                                                |
| Whether X taken up again lets the stream go | Yes: the pass that finds that no named stream has ended elsewhere any more resumes it     | An outage parked 24 waiting streams and each was resumed by hand in the order of their edges; a park is told, not silent | `waitOf`, read at each pass; `scheduling/after.ts`; record 0017       | Cheap: one function of the application and one line of `isOpen` say it |
| An X parked for a passing reason            | The stream waits while boros still takes X up by itself                                   | Boros counts such a park as an end only once it leaves X to its owner                                                    | `scheduling/revisit.ts:74-78`; `scheduling/open.ts:5`                 | Cheap: one function                                                    |
| Where the edge is read                      | From the first event and each `AfterReplaced`, by the work, and not folded into the state | It matters only before the first start, and `evolve.ts` has seven restructurings queued                                  | `run.ts:48-55`; `docs/design/stream-state.md`                         | Cheap: a state is never stored                                         |
| A name of another project                   | Refused as a name of no stream                                                            | Work never crosses from one project to another, and the names of streams are one for the whole store                     | Record 0023; `front.ts:195-201`                                       | Cheap                                                                  |
| A cycle                                     | Looked for only in a request that says `replaces`, which is refused with the name         | Names must exist when they are named, so only a replacement may name a younger stream                                    | Judgment                                                              | Cheap; a name reserved before it exists would bring the check          |
| X cancelled, and asked again by a new name  | `replaces` in the new request tells each stream that waits, by an event of its own        | The edge was fixed at the opening, so whoever waited stayed parked for good and had to be asked again too                | `state/events.ts`; record 0002                                        | One-way                                                                |
| A stream that waits                         | Holds no place, keeps its turn                                                            | A barrier between waves costs as much as the slowest stream (93 minutes against 31)                                      | `scheduling/schedule.ts:57-75`; the report on the old version's graph | Cheap                                                                  |
| The most names                              | Eight                                                                                     | An accepted answer opens at most eight units                                                                             | `docs/design/interview.md`                                            | Raising is cheap, lowering one-way                                     |

## What each unit leaves alone

- `#2109` changes no rule of the fold, no effect, and no rule of an existing park reason.
- It adds no list of files, no ownership of files and no split of a request.
- It rewrites on purpose the reference files of the route that takes a request and of the card; `#2304` rewrites the first of them again, for `replaces`.
- It adds its recorded lines to the kept log: an opening with `after` of each kind, a `StreamParked` with `cameAfter`, and `AfterEnded`; `#2304` adds an `AfterReplaced`, a `ReplaceAfter` and a whole stream with two of them.
- Its properties: a stream that names another never starts before the other is merged; it is parked in the pass in which the other has ended elsewhere; no sequence of requests, with and without `replaces`, builds a cycle.
- `#2110` does not change what the edge means.

## Out

- Which files a stream may write, and the locks of the hot files: they stay with whoever submits.
- An edge that an issue says.
- Releasing a stream from an edge with no other name in its place: a new request without it.
- A name reserved before its stream exists.

## Not settled

- **How many reads a waiting stream costs a pass.**
  One log for each named stream that has ended, and the one of the first of its chain when that is another, at each pass while the stream waits for a place or stays parked as `after_ended`; nobody counted waiting streams, since none exists.
  Meanwhile the reads are as above, and a count of the store answers it once streams wait.

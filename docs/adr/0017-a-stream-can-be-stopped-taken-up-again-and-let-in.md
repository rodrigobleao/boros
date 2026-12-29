# 0017. A stream can be stopped, taken up again and let in

Status: accepted, after the phases. It changes the last point of record 0014. Amended on 2026-12-23:
a change above what its request lets in no longer waits. Amended on 2026-12-24: an authorization
holds for the commit that only settles a clash with the trunk. The last sections say how. Amended on
2026-12-27: what a stream spent no longer keeps it from being taken up.

## Context

boros never asks. A stream that cannot go on is parked, says why, and the rest of the work goes on. Until
now a parked stream was a dead end: nothing could take it up again, nobody could stop a stream that was
working on the wrong thing, and a change above the tier of autonomy had no way in but a new policy.

Three facts shaped the decision. A run is a process that outlives boros, so recording that a stream was
stopped does not stop its work. An effect may be picked up a moment before the stream is stopped and
started a moment after. And whoever lets a risky change in has to know which commit they let in.

## Decision

- **Three orders come from whoever answers for the work**, at the moment they choose: cancel, resume and
  authorize. boros waits for none of them.
- **A parked stream keeps where it stopped.** Taken up again, work that was refused is done again with what
  was found, a run that was stopped midway goes on from what it left, and anything else is asked for again
  as it was. What the policy gives a step is given anew only when the stream had used it up. What the
  stream spent stays spent, and keeps no stream from being taken up: past its forecast, its analyst
  reads the work before the next run, or after it when that analyst had ended the stream.
- **Whatever a stream asked before it stopped never counts later.** When it waits again, it waits under a
  new number, and a report of the old one answers nothing.
- **Cancelling parks the stream and gives up what it waited for in one transaction**, so nothing carries
  that out later. Then the work under way is ended. A stream that is entering the trunk is not cancelled:
  the trunk may already hold it. A parked stream may be cancelled: it stays where it is, is never taken
  up again by boros, and a cancelled one that needed authorization still needs it. The cancel gave
  that change up, so authorize refuses it too, and only a new request brings it again.
- **A stream that an agent works for is told to stop first, and parked by the last word of that work.**
  The run is told, says what it consumed and ends, and is ended if it does not. Its report parks the
  stream whatever it says of the work. So what a stopped session consumed counts in what the
  stream spent like any other, and the session it left is the one that the stream goes on in if it is
  taken up again. Ending the process at once, which the first version did,
  left that consumption on no record: a real run showed it.
- **Stopping work leaves a mark in the folder of its job, and the mark is never taken away.** The folder is
  named after the effect, and an effect is asked once. A job writes its name and then looks for the mark.
  Whoever stops it writes the mark and then looks for the name. One of the two always sees the other, so a
  job that was stopped never runs, also when the two happen at the same moment.
- **A boros that starts ends every piece of work that no pending effect waits for.** That is what a boros
  leaves behind when it dies between recording a cancel and ending the work.
- **A change above the tier of autonomy is read first, and then waits.** Whoever lets it in is shown a
  change that a reviewer approved. The authorization may name the commit that was looked at, and then
  counts only for that commit and for the repairs of it that the last section allows. Taking a stream
  up again is never an authorization.

## Consequences

- The bounds of the policy on attempts, rounds of review and the rescue hold each time a stream is taken
  up, not for the whole life of a stream. What it spent is counted for its whole life.
- A parked stream is no longer final. A report counts it as parked until someone takes it up.
- Where a stream goes on from is computed from where it stopped, by the rule that applies the events. A
  change to that rule changes how an old log is read, so it needs the care of a change to an event.
- A run that is cancelled is paid for, and recorded. Nothing gives back what it consumed. A run whose
  runtime does not listen is ended after a moment, and then what it consumed is on no record.
- A stream that was told to stop holds its place until the last word of its work arrives. That takes a
  boros that works: told to stop while none does, it is parked when the next one starts.
- A diagnosis, a new plan, an analyst or a review that its runtime put off is the exception: a cancel
  parks it at once, so that it never keeps a place while it waits. The rules of a stream read no clock,
  so this holds also once its hold ended and its agent started, and what that agent consumed is on no
  record.
- A conflict with the trunk and a rebase that broke the gates were not repaired by boros then. Both now
  climb the ladder of record 0024, and a stream parked after either is repaired when it is taken up.
  The event that takes up a stream that broke on top of the trunk says so, and a log written before,
  which sent such a stream back to the same gates, is still read as it was written.
- Whoever may ask for work may stop any stream and take any up again, and let a held change in: boros has
  one owner.

## Amended on 2026-12-23

The owner decided that nothing depends on an answer of theirs: everything is said when the work is
asked. So a request may name up to which tier its change enters the trunk by itself, `autonomy`, lower
or higher than the policy, and the policy says it for a request that names none. A request of boros
itself names none, and stays under the cap of record 0025. A change above what its request lets in is
still read first, and then its stream ends: parked, with the work kept on its branch. Nothing waits
for it, it holds no place, and it is told like any other stream that is over. `authorize` remains, as
the control of the owner afterwards that record 0006 keeps, and boros never waits for it. The log
still writes the reason as `needs_authorization`, so that the logs that exist read as before.

## Amended on 2026-12-24

An authorization was lost at every clash with the trunk: the repaired change is a new commit, so it
parked again, and the owner had to say the same thing once more. Of the 14 authorizations in the log
of the installation of boros itself, 4 were such repeats. The owner decided that the word holds for
the commit that only settles a clash. The authorization keeps the tier of the commit and the files of
its judges that it touched. A repair for a trunk that took other work first, by a clash of lines or by
gates that refuse the change on top of it, is read again whatever its tier, and once a review passes
it boros lets it in under that word, by itself, when it is not above that tier and touches no file of
its judges that the commit let in did not. Anything else since the word, a review that finds problems
or a park, ends it. A log written before kept neither, and its word holds for that commit alone.

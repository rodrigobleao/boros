# 0025. What boros asks of itself is told apart in the log, and held tighter

Status: accepted, after the phases. It makes concrete the last point of record 0006.

## Context

boros improves the projects it works on, its own repository among them, without asking anyone
(record 0006). A model reads what was measured and says what to change, and that is the one place
where the party that proposes the work is the party whose work is judged. Record 0006 says that
boros never loosens its own limits. No program can hold a paragraph of free text to that.

Two things are written in the log for good, so they had to be settled before the first such stream:
how a stream that boros opened for itself is known from one that somebody asked for, and what is
kept of why it was opened.

## Decision

- **A stream is boros's own when the system is behind the event that opened it.** No entry point
  lets anyone ask as the system: whoever asks there is a person or a service. Nothing else marks
  the stream, and no list of such streams is kept beside the log.
- **The event that opens it says what the request rests on:** the facts that a program read from
  the log, word for word, a few at most. The intent stays what a request is: words about the work.
- **Code decides what becomes of a proposal.** The answer of the model is held to a schema. A
  proposal that quotes none of the facts it was given is dropped. So is one whose facts all found
  a stream of boros's own before, under whatever name. How many are opened is counted, in a day and
  at once, by numbers of the project file, and by nothing else.
- **Such a stream is held to a policy made from the policy of the owner, which only tightens.**
  Every change of it is read by the reviewer before the trunk, whatever its tier. A change that
  touches what decides how a change is checked, or what tells an agent how to work, is of the
  highest tier, and that tier is never one that boros takes into the trunk by itself. The kernel
  makes that policy, and the application holds the stream to it by its first event.
- **The look in which a model proposes is no stream.** It is one run that reads the repository and
  writes nowhere. A look is named after the hour it reads to, and is found again by that name.
- **Since the daily reading, a model proposes no stream any more:** the owner is shown what it found.

## Consequences

- The owner sees in the summary what boros asked for, on which facts, and what became of it, and
  the history of a stream says who asked for it.
- What boros asks of itself costs one reading more than the same change asked by its owner.
- The fence is as good as the lists of the policy. A check that no list names is not seen: for the
  repository of boros, the owner names its policy, its rules and its gates there.
- A test that loses lines in such a stream is read, at the tier the owner set for that, and does
  not wait for anyone: honest work edits tests too often for every such change to wait.
- A look is not taken twice only while the runtime finds a run again by its name. The one that
  boros has does, from the folder of the run.
- Each run of a look is recorded once, under its name, apart from the streams, with what it
  consumed, how it ended and the streams it opened, so that its cost is in the log too, and in
  the total of the report and of the summary.
- Not built: a number that a change is meant to move, and its revert when the number does not
  move. Troubles are in no log, only the open ones are kept, so they are not among the facts.

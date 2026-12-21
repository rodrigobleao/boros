# Measurements

The charter says that each phase ends with a measurement, and that what is not measured does not get in.
This file holds the numbers, with how each one was taken. A number here is never rounded in favor of
boros, and a target that was missed says so.

The baselines of version 0.4 come from two weeks of its own telemetry. The numbers of version 0.5 come
from its event log, where every run and every review records what it consumed.

## Phase 1: the skeleton

- The whole path from a request to the trunk runs with real git, a real database and real commands,
  with a runtime that follows a script.
- The process was killed before and after every call to the outside world, with fakes and again with
  real git and a real database, and the entry point was killed for real. Every stream was delivered
  once, and nothing unverified entered the trunk.

## Phase 2: real agents

### What was run

34 real tasks on a real repository that is not boros: small changes to its documentation, each one a
request with one step, carried out by Claude Sonnet 5.5 through the Claude adapter, with the gates of
that repository. 33 were delivered, all of them at the first run. One was parked, by a defect of the
adapter that was then fixed (the agent was refused a folder that it had every right to write). The 34
tasks cost 2.46 dollars and 4.44 million tokens in total.

| Batch                                | Delivered | Tokens, median | Cost, median | Start to merge, median |
| ------------------------------------ | --------- | -------------- | ------------ | ---------------------- |
| A. Medium effort, before the fix     | 19 of 20  | 134,000        | $0.075       | 24 s                   |
| B. Medium effort, after the fix      | 7 of 7    | 119,000        | $0.071       | 21 s                   |
| C. Low effort                        | 7 of 7    | 95,000         | $0.054       | 21 s                   |
| D. The lean variant, same tasks as B | 7 of 7    | 77,000         | $0.055       | 17 s                   |

The same kind of task in version 0.4, over 47 of its cards: 376,000 tokens and 0.27 dollar for the
agent that implemented, and 574,000 tokens and 0.51 dollar with the review and the other roles around
it. Tokens are all the tokens a model processed: new, written to the cache, read from the cache and
written out.

### Against the targets

| Indicator                               | 0.4           | Target         | 0.5, measured            |
| --------------------------------------- | ------------- | -------------- | ------------------------ |
| Tokens per merged unit, median          | 2.8 million   | at most 0.3    | 0.08 to 0.13, small task |
| Agent sessions per merged unit          | 6.5           | at most 2      | 1.0, small task          |
| Approved at the first pass              | 41%           | 80% or more    | 97% (33 of 34), by gates |
| Start to merge for a small task, median | 23 minutes    | 5 minutes      | 17 to 24 seconds         |
| Context read before a session starts    | 42,000 tokens | at most 10,000 | 9,300, or 5,300 lean     |

These are small tasks with no review. The same indicators for a feature of several steps, with a
review, are owed by phase 3.

### The stopping point

The charter says: if a small task does not cost at least five times fewer tokens than in 0.4 by the end
of phase 2, the design is reviewed before anything else is built.

Compared like with like, against the 574,000 tokens of the same kind of task in 0.4:

| Route                           | Times fewer tokens | Times cheaper |
| ------------------------------- | ------------------ | ------------- |
| Medium effort, the default      | 4.3 to 4.8         | 6.8 to 7.2    |
| Low effort                      | 6.0                | 9.4           |
| The lean variant, medium effort | 7.5                | 9.3           |

With the default route the target was missed by a little. With either of the other two it was met. So
the design was reviewed, as the charter demands, and this is what the review found.

- What the control plane owns shrank as designed. One session per task in place of 6.5, no session
  spent on review or on the paperwork around a card, and under 10,000 tokens read before the work
  starts in place of 42,000.
- What is left is the loop of the agent itself. Every turn reads the prompt, the tools and the
  conversation so far again, and a small task takes ten to fourteen turns. Measured for one turn:
  9,300 tokens with the prompt of Claude Code and six tools, 5,300 with a short prompt and four tools.
- That cost belongs to the runtime and to the route, which are policy. It does not belong to the kernel,
  the event log or the ports, and no change to them would lower it.

The decision was to keep the design and to go on. The default stays at medium effort with the full
prompt, because the lean variant was measured on seven tasks of documentation, which is too little to
make it the default for code. The lean variant and the effort are one line of policy each. The measure
is taken again on code in phase 3, and the default changes if the result holds there.

### What was checked against the real services

- The Claude adapter, with a check that is run by hand and spends a few cents: a step, the same session
  picked up again, content in a folder that Claude Code protects, an agent told to break out of its
  isolation in six ways, and a reviewer that may only read. All 19 checks hold.
- The reading of the quota of Claude, which spends no tokens.
- The Codex adapter is written against the real output of its command line and is tested with a
  stand-in. It was not run against the real service: the account was out of quota for the whole phase.
  That check is owed.

## Phase 3: streams and verification

In progress. Measured so far:

- The rules of a stream are checked by properties over generated sequences of commands. A count over
  100 of them: 55 reach the assessment of the change, 47 the trunk, 37 end parked and 10 are reviewed.
  Before the generator was tuned, 2 in 300 reached the assessment, and a defect in the effects of a
  parked stream passed unseen.
- 27 deliberate wrong changes to the rules of the kernel, and 11 to the use cases, are all caught by
  the tests.
- The stronger generator found a second defect on its first run: a review that was put off could be
  reported twice and counted twice. Record 0009 has the rule that came out of it.

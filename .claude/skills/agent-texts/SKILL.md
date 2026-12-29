---
name: agent-texts
description: How to change what boros or this repository tells an agent - the step texts, the briefs, the descriptions of answer schemas, the facts of a proposer, the texts of .claude/skills. Use it before you add or reword a sentence there.
---
# What agents are told

## In short

- A run reads its guide, one message (frame, request, step, checks, step text, earlier runs, how to
  answer) and the descriptions of the fields it answers into. A reviewer gets no guide.
- Before you add a sentence: would a program hold it? Then write the check or the field. Is it said
  already in one of those places? Did a run fail without it?
- A step text in `packages/cli/skills` is for every project. A rule of this repository goes in `AGENTS.md`,
  in a text of `.claude/skills/` or in a check.
- A description in an answer schema is read as an order: it must agree with the step text.
- A number in a sentence comes from the constant that holds it.
- A proposal is dropped when every fact it quotes was used before (`propose.ts`). Reword a fact in
  `evidence.ts` and old work may be proposed again.
- Once `#2105` lands, a brief will join a text of `.claude/skills/` cut at 1,500 characters from its first
  byte; until then a run reads it whole, when `AGENTS.md` sends it there. What a run needs goes first.

## How to think about it

An agent that boros runs reads, in this order: the system prompt with the repository's guide; one message
made of a frame, the request, the step, the checks, the step text, what earlier runs left, and how to answer;
and the descriptions of the fields it answers into. It runs with no settings of the repository, so nothing of
`.claude/` reaches it unless a program puts it there: the key `texts` of the project file
(`docs/design/kits.md`) will join at most two texts after the step text, chosen by the gates and the paths of
the stream, never by a model.

### Before you add a sentence

1. **Would a program hold it?** Then write the check, or the field in the answer, and no sentence.
2. **Does the model lack it?** Keep what it cannot find by reading the repository: what boros does with its
   work, what it may not do here, what a check printed, where earlier work is.
3. **Is it said already?** Each meaning lives in one place. When two say it, the next edit changes one and
   they contradict each other.
4. **Did it fail without the sentence?** If the model does the right thing unasked, add nothing.

### When you write it

Say what to do and why, once, in a plain sentence: no capitals for weight, no "make sure", no list of excuses.
Say the target before the prohibition, and keep a "never" for what has no exception. Generic advice about how
to write code costs a strong model more than it gives: of 98 public skills measured, 92 had no significant
effect. What helps is what the model is missing about this repository: where a thing lives, the trap a stream
fell into, the file to read first.

### What `docs/design/agent-texts.md` changes

The briefs gain six typed lists (`notRun`, `notDone`, `noticed`, `disputed`, `unverified`, `before`), one
function for what a program printed (`printedBy`), and sentences written there word for word. No unit of boros
edits a file of `packages/cli/skills`: the step texts change by hand. Read the note before you touch
`brief.ts`, `review-brief.ts` or `run-contract.ts`.

### The facts of a proposer are kept word for word

A stream that boros opens for itself quotes the facts it rests on, each copied whole
(`packages/application/src/improve/proposal.ts`), and a proposal whose facts were all used before is dropped
(`packages/application/src/improve/propose.ts`). So the wording of a fact in `evidence.ts` is part of what boros
remembers: a reworded fact is a new fact.

### A text of this library

One file serves a session by hand, which loads it by its `description`, and a run, which is given it from its
first byte and cut at 1,500 characters. So the front matter stays short, and "In short" holds only what an
agent would get wrong here without it, each line tied to a file or a real mistake. A rule a check holds goes
only under "What the checks hold". A text that a step never needs has no entry in the project file.

### These files are judges

`packages/cli/skills/**`, `.claude/**` and `AGENTS.md` are in the default list of judges of
`packages/kernel/src/plan/risk.ts`: a change to them is raised to the reviewed tier, and in a stream that
boros opened for itself, to the highest.

### Where this comes from

The four questions: the analysis of what agents are told of this repository, after the vendor's guidance on
writing for agents and Superpowers' "match the form to the failure". The measured effect of public skills:
SWE-Skills-Bench, and a second study where 18 of 24 pairs of skill and agent did worse. A text left to the
model's choice was not opened in 56 percent of cases: Vercel's measurement, the reason no model chooses one.

## What the checks hold

- What each brief contains: `packages/application/src/briefs/tests/brief.test.ts`, and `review-brief.test.ts`,
  `ladder-briefs.test.ts` and `plan-brief.test.ts` in the `tests` of `review`, `recovery` and `planning`.
- A brief over its budget does not parse: `MAX_BRIEF_CHARS` in
  `packages/application/src/agent/run-contract.ts`.
- The length of `AGENTS.md`: `boros/agent-guide-size`.
- A path or a script named in a document that is not there: `boros/doc-path`, `boros/doc-script`.
- A change to a step text, a skill or the guide is raised to the reviewed tier: `packages/kernel/src/plan/risk.ts`.

Not held by any program: whether a sentence is said twice, agrees with a schema's description, or was needed.
The reviewer reads those.

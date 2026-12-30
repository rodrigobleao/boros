---
name: ask-boros
description: How to write a request or an issue that boros can plan, carry out, check and merge with nobody answering a question. Use it when you write an issue or a request file for boros, or when a stream was parked or sent back by its reviewer for something the request did not say.
hand-only: true
---
# Asking boros for work

Nobody answers a question after you ask. The planner writes down what it took for granted and goes on, and
the reviewer reads the change against your words. So the request is the whole contract.

## How to think about it

### What the request holds

As much as the work needs, and no more: a request file or an issue may have up to `MAX_INTENT_CHARS`
characters (200,000, `packages/kernel/src/plan/plan.ts`), an issue with its comments. It is never cut, and
every agent of the work reads it whole. Aim at 2,000 characters (`TARGET_OWN_REQUEST_CHARS`): passing that
refuses nothing, so keep every condition of done even when it takes more. Two limits protect, and are no size
to aim at: `MAX_OWN_REQUEST_CHARS` (8,000) for what boros and its agents write, and `MAX_INTENT_CHARS` for
what a person asks. A request says:

- **What is wrong or missing, and what shows it.** A fact, a command and what it prints, a line of a log.
- **What must be true when the work is done, one sentence for each thing.** Work is most often sent back for
  one sentence of the request that was passed over (six of thirteen findings in `docs/measurements.md`, "After
  the phases: why a review sends work back"), so a sentence that holds two requirements is two chances to lose
  one.
- **Which test holds each of them**, in words: "a test fails when the token is past its date".
- **Every rule that a check holds and the repository does not say.** A gate that refuses for a reason no file
  states costs the stream its tries, its diagnosis and its rescue before anyone learns the rule.
- **What is out of it.** One line.

Name the behaviour and where it belongs. Name a file only when the design note already does: the planner
reads the repository as it is on the day it plans.

### Before you send it

- **One thing.** A plan holds at most `MAX_STEPS` steps (20). Two things are two requests.
- **Few assumptions.** A plan that rested on seven assumptions or more was approved at the first review 0
  times in 8, against 14 of 33 for the others (`docs/design/agent-texts.md`). What a planner must guess, say.
- **Know where it will stop.** A change that touches the kernel, the jobs, the store, the adapters that
  isolate, `tools/` or `lint-rules/` waits for the owner in the installation that works on this repository,
  whatever the request says. Cut the request so that the part that can enter alone does.
- **When both sides of a promise change** (a fake and an adapter, the API and its document), say that both
  must answer the same and that the suite of the port holds it.
- **Order.** Until a request can name the streams it comes after (`docs/design/stream-order.md`), send the
  next unit only when the one it needs is in the trunk.

### An issue is a way to ask

An issue of the forge becomes a request (record 0023), and what its page does not show is to be kept out of
the intent (`docs/design/exits.md`): write it all where the page shows it. The comments of the people who may
ask are part of the request as they stand when the issue is taken, so correct the text in a comment before
that: what is written later is not read. The log stays the truth: a stream is followed with `boros status` and `boros history`, not on the
issue.

### Where this comes from

The form boros asks of its own proposer (`packages/cli/skills/propose.md`), the agent brief of a published
skill collection, and the reviews and climbs of the ladder in `docs/measurements.md`.

## What the checks hold

- An intent over its length: the schema of a request, `MAX_INTENT_CHARS`. An issue over it is not taken, and is
  told so in a comment.
- A request that boros or one of its agents writes, over 8,000 characters: `handleCommand`,
  `MAX_OWN_REQUEST_CHARS`. Nothing refuses one for passing the target.
- A plan of more steps or assumptions than its limits: `MAX_STEPS`, `MAX_ASSUMPTIONS` in
  `packages/kernel/src/plan/plan.ts`.

Nothing else of a request is held by a program: it is free text.

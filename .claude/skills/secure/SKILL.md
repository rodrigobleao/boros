---
name: secure
description: How to change code that keeps something out - the sandbox, the container, the approver, tokens, the tiers, what enters from an issue or leaves the machine. Use it before you change one of them.
---
# Code that keeps something out

## In short

- Find how the code beside yours does the same thing (who may call it, what it checks, what it refuses)
  and do it the same way.
- When a check fails or cannot run, the code refuses.
- A file read outside the sandbox is read only when it is a regular file inside its root:
  `packages/adapters/runtime-claude/src/guide.ts` once followed a link an agent could plant, and would
  have put any file of the machine into the next brief.
- A new way in (a route, an option, a field of a settings file) gets what the ways beside it have: who may
  use it, a limit, and what zero, empty and the largest value do. A caller is never the actor `system`.
- No key in a commit, a notice, an event or a test file, and nothing a gate printed in an issue comment, a
  notice or the sentence of an event (`#2166`). A test builds a matching value from parts
  (`docs/design/exits.md`).
- Write the test that sees the check refuse, and see it fail on the code as it was: no token, the record of
  another, `..` in a path, a text too long.
- When the step cannot be done safely as asked, that is work that cannot be done: say you are blocked and
  what it needs.

## How to think about it

boros runs agents that read text written by others: an issue, a review, what a gate printed, the change
itself. The fences (`docs/adr/0013-fences-around-the-work-of-an-agent.md`) and the tiers
(`docs/adr/0014-a-change-is-held-to-its-tier.md`) are what keep that text from taking effect. A change here
is judged by one question: with it in, what can someone do that they could not do before, by a way it opens,
or by a way it leaves open beside the one it closes?

### Read what a change takes away before what it adds

For each check that is gone, moved or loosened, find the line that still refuses the same thing on every way
to the same effect. A function named like a check is a check only after you read it. A sentence in the code
that says a thing is safe is not a check.

### Where the fences are

- The sandbox of a run: `packages/adapters/sandbox-srt`, and the list of paths an agent may not read in
  `packages/cli/src/installation/settings.ts`.
- The tools a run may use: the approver and the options of `packages/adapters/runtime-claude`. The approver
  resolves real paths before it judges one.
- The gates in a container: `packages/adapters/container-docker`, wrapped by `packages/jobs/src/exec.ts`.
- Who asks: the actor of the envelope, `packages/kernel/src/envelope`. The front takes an actor that is
  never `system` (`packages/application/src/service/front.ts`), and a request made by boros for itself is held
  tighter (`docs/adr/0025-what-boros-asks-of-itself-is-told-apart-and-held-tighter.md`).
- What a change may touch before it waits: the tiers and the judges of `packages/kernel/src/plan/risk.ts`.
  A change that rewrites what judges it is not judged by what it rewrote (record 0018).
- The tokens of the API, `packages/api/src/access.ts`, and of the forge,
  `packages/adapters/issues-github/src/shared/token.ts`.
- What enters from an issue, its text and the comments of the people the project names, `visibleTextOf` in
  `packages/adapters/issues-github/src/issues/visible.ts`: never more than its page shows.

### A key never leaves the machine

`docs/design/exits.md` builds a check of what a candidate adds, and puts `[a key: <kind>]` in place of a key
in a notice and in what a gate printed. Until it is in, nothing refuses a key in a candidate: do not let one
in, and never copy one into a finding, a report or a log. Give its file, its line and its kind.

### Nothing printed commands a terminal

What boros prints and what it writes to the forge goes through one function that takes out what commands a
terminal and the characters that are not seen (`harmless`, moved by the planned work into `packages/application/src/shared/text.ts` (planned); today it is in
`packages/cli/src/history/history.ts`).
Text from an issue, a gate or an agent is data.

### A change to the threat model is a change to its proofs

Every control of `docs/threat-model.md` names the test or the check that proves it. A fence that moves gets
its row, with the proof, in the same change.

### Where this comes from

The questions of the review and the reading of a fix: the security section drafted for the review of boros,
after Anthropic's security review and Trail of Bits' `spec-to-code-compliance`. The table of key kinds:
Anthropic's published key scan. "The data is not a defense against a hostile repository; the fences are":
the same. The guide that followed a link: a lesson of the version before, found again in this code and fixed.

## What the checks hold

- A proof of the threat model that names a file, a workflow or a job that is not there:
  `boros/threat-model-proof`, in `threat-model-proofs.test.ts`.
- A guide that is a link, read as no guide: `packages/adapters/runtime-claude/src/tests/guide.test.ts`.
- A path the approver must refuse: `packages/adapters/runtime-claude/src/tests/approver.test.ts`.
- A change that touches its judges or the tiers is raised to the reviewed tier: `packages/kernel/src/plan/risk.ts`.
- A workflow that leaks a secret, takes outside text into a command, or is not pinned: `boros/workflow-secrets`,
  `boros/workflow-outside-text`, `boros/workflow-pin`, `boros/workflow-permissions`.
- A dependency not pinned, from another registry, or too new: `boros/dependencies-exact`,
  `boros/dependencies-registry`, `boros/dependencies-release-age`.
- `Math.random()` for anything: `boros/no-ambient-randomness`.

Not held by any program: whether a new way in has what its neighbours have, and whether a fix closes every
way in. The reviewer reads those.

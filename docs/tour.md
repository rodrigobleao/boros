# A tour in ten minutes

Seven stops for a reader who wants to see how boros is built and has no time for the whole map. Each
stop is a file to open, and what to notice there. [The architecture map](architecture.md) has the rest,
and [the decision records](adr) have the reasons.

## 1. The rules of a stream are three pure functions

Open [`decide.ts`](../packages/kernel/src/decide/decide.ts),
[`evolve.ts`](../packages/kernel/src/evolve/evolve.ts) and
[`effects.ts`](../packages/kernel/src/effects/effects.ts), and look for `decide`, `evolve` and `effectsOf`.

- `decide` takes the state of a stream, a command and the policy, and answers the events that happen or a
  rejection. `evolve` applies one event to the state, and `effectsOf` says what an event asks of the
  outside world, as data.
- None of the three reads a clock, a file or a random number, and the linter refuses a kernel that tries.
  The state is a union told apart by `status`, in [`state.ts`](../packages/kernel/src/state/state.ts), and
  the switch of `applied`, which `evolve` reaches, has no default: a new kind of event does not compile
  until it is handled.

## 2. One use case, with the process dying at every call

Open [`application.test.ts`](../packages/application/src/scenarios/application.test.ts) and find "the process
dying at any call to the outside world".

- The work of a stream of two steps makes twelve calls to the outside world. The test kills the process
  before and after each of them, starts a new one over the same store and the same world, and wants the
  stream in the trunk once, each step committed once and the end told under one id.
- Nothing lists those calls by hand. The first test of the group counts them, so a call that someone
  adds and does not die at fails it, and [`deaths.ts`](../packages/application/src/testing/deaths.ts)
  dies at every method that a port gets. [`death.test.ts`](../packages/cli/src/scenarios/death.test.ts) does the
  same with a real git and a real database.

## 3. One contract, passed by git and by the fake

Open [`workspaces-contract.ts`](../packages/application/src/testing/workspaces-contract.ts).

- It is one suite of tests that takes an implementation as its argument. Two files call it:
  [`contract.test.ts`](../packages/adapters/workspace-git/src/scenarios/contract.test.ts) with real git worktrees,
  and [`memory-workspaces.test.ts`](../packages/application/src/testing/memory-workspaces.test.ts) with
  the world in memory that every test of a use case runs against.
- So a use case that passes against the fake is not contradicted by git. The cases are the ones that a
  crash makes: an order that is asked twice answers the same commit, and a step that changed nothing is
  sealed once.

## 4. What comes after a failure is one function

Open [`ladder.ts`](../packages/kernel/src/retry/ladder.ts), then
[`ladder-properties.test.ts`](../packages/kernel/src/retry/tests/ladder-properties.test.ts).

- `nextRung` is the whole order, in one short function: the same hands again, a diagnosis, the rescue,
  each contender, a new plan, the park. A review that finds a step of the plan wrongly asked goes
  straight to the new plan while one is left. A run past its time limit goes on once when commands
  took most of its time, and otherwise goes straight to the new plan too. No model chooses the next
  rung, and every failure of a stream comes through this file. Where the park would be for the attempts of
  the step, `askAnalystOrParkStream` has an analyst read the work first.
- The properties run it over generated streams in any state. They hold that a stream that never
  succeeds ends within the sessions that the policy allows when its analyst says stop, that no rung is
  taken twice for a step until every rung is given anew, and that what is left is planned again after a
  failure at most as often as the policy says.

## 5. The gate that tries a change wrong holds its own code

Open [`tests.ts`](../tools/mutation/src/runs/tests.ts) of the mutation gate, and the job `mutation` in
[`verify.yml`](../.github/workflows/verify.yml).

- The gate makes a wrong change to each line that a stream changed and wants a test to fail for each.
  The tool is a package of this repository like any other, so a change to the tool is tried by the tool.
- A line that no test can see go wrong has to say so right above it, with its kind and its reason, as
  the comments that start with `// unobservable:` do in that file. A change may excuse one line in ten that way, and
  whoever reviews it reads each reason. [Its README](../tools/mutation/README.md) says how to run it on
  another project.

## 6. A decision that a measurement changed

Open [record 0024](adr/0024-a-failing-step-climbs-a-fixed-ladder.md), and the section "The ladder
climbed with real models" at the end of [the measurements](measurements.md).

- The record first said that a contender is told the step and the diagnosis, and nothing of what the
  others did or were told. Run with real models, seven contenders of seven repeated the refusal that the
  gate had just given the rescue.
- The record now says that whoever starts a step again is told what the gates answered to the earlier
  tries, and it keeps the number that changed it. The same section lists four more things that the run
  showed wrong in what a model is told.

## 7. Measurements that report a miss

Open [the measurements](measurements.md) and read "The stopping point", "Against the targets" under
phase 3, and "boros publishes by itself, and works on two streams at once".

- The charter set a stopping point: a small task had to cost five times fewer tokens than in version
  0.4, or the design would be reviewed. With the default route it cost 4.3 to 4.8 times fewer, the
  document says that the target was missed, and the review it asked for is written there.
- Later, on its own repository, eight requests took a median of 7 sessions for a target of 2, and none
  was approved at its first reading for a target of four in five. The document says that this is where
  version 0.4 was, and what was changed next.

## Then

[The threat model](threat-model.md) says what each control is proven by, and what is left open.
[The charter](charter.md) says what each part still owes.

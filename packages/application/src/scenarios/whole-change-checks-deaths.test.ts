import { type CommitId, type GateOutcome, type Policy, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_REMOTE_REFUSAL,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
  CALLS_THAT_COMPARE_WITH_PASSED_FILES,
  CALLS_THAT_LOOK_AT_THE_TRUNK,
} from "../testing/calls.ts";
import {
  ChecksWithTrunkReadApart,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  PROJECT_CHECKED_ONCE_WHOLE,
} from "../testing/checked-projects.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { FINDING } from "../testing/record-logs.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "../testing/requests.ts";

const reviewed = PolicySchema.parse({
  ...TEST_POLICY,
  review: { fromTier: "T0" },
  gates: { rerunsOnFailure: 1 },
});

const WORKSPACE_CLEARED = 1;
const REVIEWER_RUN = 1;
const CALLS_OF_A_REVIEW = WORKSPACE_CLEARED + CALLS_OF_LOOKING_FOR_A_GUIDE + REVIEWER_RUN;
const CANDIDATE_RENEWED = 1;
const REBASED = 1;
const STEPS_LOOKED_UP = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS_OF_TWO_STEPS = 2 * CALLS_OF_A_STEP;
const CALLS_ONCE_APPROVED = CALLS_FROM_THE_TRUNK_ON + TRUNK_READ_AFTER_ENTRY;

type Outside = { readonly world: FakeWorld; readonly checks: ChecksWithTrunkReadApart };

function refusingTheFirstCommit({ checks }: Outside, refusal: GateOutcome): void {
  let refused: CommitId | undefined;
  checks.onChecks = (commit) => {
    refused ??= commit;
    return commit === refused ? refusal : { kind: "passed" };
  };
}

type Life = {
  readonly of: string;
  readonly calls: number;
  readonly questions: number;
  readonly project?: typeof PROJECT_CHECKED_ONCE_WHOLE;
  readonly policy?: Policy;
  readonly writtenBySteps?: readonly number[];
  readonly play: (outside: Outside) => void;
};

const lives: readonly Life[] = [
  {
    of: "is judged there once, as a whole",
    calls: CALLS_OF_TWO_STEPS + CALLS_OF_A_REMOTE_PASS + CALLS_OF_A_REVIEW + CALLS_ONCE_APPROVED,
    questions: 1,
    play: () => {},
  },
  {
    of: "is judged there after every step",
    calls:
      CALLS_OF_TWO_STEPS +
      2 * CALLS_OF_A_REMOTE_PASS +
      CALLS_THAT_COMPARE_WITH_PASSED_FILES +
      CALLS_OF_A_REVIEW +
      CALLS_ONCE_APPROVED,
    questions: 2,
    project: PROJECT_CHECKED_AFTER_EVERY_STEP,
    play: () => {},
  },
  {
    of: "is refused there in doubt, and asked about again as another commit",
    calls:
      CALLS_OF_TWO_STEPS +
      CALLS_OF_A_REMOTE_REFUSAL +
      WORKSPACE_CLEARED +
      CANDIDATE_RENEWED +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_A_REVIEW +
      CALLS_ONCE_APPROVED,
    questions: 2,
    play: (outside) =>
      refusingTheFirstCommit(outside, { kind: "failed", gate: "verify", detail: "timed out" }),
  },
  {
    of: "is refused there for certain, and answered by a run",
    calls:
      CALLS_OF_TWO_STEPS +
      CALLS_OF_A_REMOTE_REFUSAL +
      CALLS_THAT_LOOK_AT_THE_TRUNK +
      CALLS_OF_A_STEP +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_A_REVIEW +
      CALLS_ONCE_APPROVED,
    questions: 2,
    play: (outside) =>
      refusingTheFirstCommit(outside, { kind: "failed", gate: "mutation", detail: "3 unnoticed" }),
  },
  {
    of: "is refused there for a line that a step wrote, and answered by a run",
    calls:
      CALLS_OF_TWO_STEPS +
      CALLS_OF_A_REMOTE_REFUSAL +
      STEPS_LOOKED_UP +
      CALLS_THAT_LOOK_AT_THE_TRUNK +
      CALLS_OF_A_STEP +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_A_REVIEW +
      CALLS_ONCE_APPROVED,
    questions: 2,
    writtenBySteps: [1],
    play: (outside) =>
      refusingTheFirstCommit(outside, { kind: "failed", gate: "mutation", detail: `src/${stream}.ts:3` }),
  },
  {
    of: "is sent back by its review",
    calls:
      CALLS_OF_TWO_STEPS +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_A_REVIEW +
      CALLS_OF_A_STEP +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_A_REVIEW +
      CALLS_ONCE_APPROVED,
    questions: 2,
    play: ({ world }) => {
      world.onReview = ({ attempt }) =>
        attempt === 1 ? { verdict: "reject", findings: [FINDING] } : { verdict: "approve", findings: [] };
    },
  },
  {
    of: "is rebased to the files that passed there",
    calls:
      CALLS_OF_TWO_STEPS +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_A_REVIEW +
      REBASED +
      CALLS_OF_A_LOCAL_ROUND +
      CALLS_THAT_COMPARE_WITH_PASSED_FILES +
      CALLS_ONCE_APPROVED,
    questions: 1,
    play: ({ world }) => {
      const { repository } = world.memory;
      const gates = world.onGates;
      world.onGates = (request) => {
        if (repository.trunk === FakeWorld.commit(0)) repository.land("notes.txt", "from elsewhere\n");
        return gates(request);
      };
    },
  },
];

function playedOutside(play: Life["play"]): Outside {
  const outside = { world: new FakeWorld(), checks: new ChecksWithTrunkReadApart() };
  play(outside);
  return outside;
}

describe.each(lives)(
  "the process dying at any call, in a stream of two steps that $of",
  ({ calls, questions, project = PROJECT_CHECKED_ONCE_WHOLE, policy = reviewed, writtenBySteps, play }) => {
    it("dies at every call that the work makes: none is left out", async () => {
      const made = await callsIn(
        testApplication({ ...playedOutside(play), project, policy }),
        async (living) => {
          await plan(living, stream, twoSteps);
          await runUntilIdle(living);
        },
      );
      expect(made).toBe(calls);
    });

    it.each(everyDeath(calls))(
      "at call $atCall, $moment it took effect: a new process asks the forge about no other commit, and the files that enter passed there",
      async (death) => {
        const parts = { ...playedOutside(play), store: new MemoryStore(), project, policy };
        const { world, checks } = parts;
        const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
        await plan(dying.app, stream, twoSteps);
        await Promise.race([runUntilIdle(dying.app), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
        await runUntilIdle(survivor);

        expect(await statusOf(survivor, stream)).toEqual({
          status: "merged",
          commit: world.trunk,
          trunk: { kind: "read", verdict: "green" },
        });
        expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
        expect(new Set(checks.judged).size).toBe(questions);
        const passed = checks.judged.at(-1);
        if (passed === undefined) throw new Error("Nothing was judged.");
        const { repository } = world.memory;
        expect(repository.filesOf(passed)).toEqual(repository.filesOf(world.trunk));
        const rounds = (await historyOf(survivor, stream)).flatMap(({ body }) =>
          body.type === "GatesPassed" && body.purpose !== "step" ? [body.remote] : [],
        );
        const steps = (await historyOf(survivor, stream)).flatMap(({ body }) =>
          body.type === "GatesFailed" ? [body.writtenBySteps] : [],
        );
        if (writtenBySteps !== undefined) expect(steps).toEqual([writtenBySteps]);
        expect(rounds.length).toBeGreaterThan(0);
        expect(rounds.every((remote) => remote === true)).toBe(true);
      },
    );
  },
);

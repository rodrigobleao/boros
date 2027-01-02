import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_REMOTE_PASS,
  CALLS_OF_A_RUN,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { beforeNextLastRound, benchWithEntryGate, type EntryBench } from "../testing/entry-gates.ts";
import { testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { namesOfGatesIn } from "../testing/rehearsals.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { timesOfFakeGates } from "../testing/times-of-gates.ts";

const SETUP_OF_THE_RUN = 1;
const STEP_SEALED = 1;
const STEPS_LOOKED_UP = 1;
const COMPARED_WITH_APPROVED = 1;
const CALLS_OF_THE_STEP = SETUP_OF_THE_RUN + CALLS_OF_A_RUN + CALLS_OF_A_LOCAL_ROUND + STEP_SEALED;
const WORKSPACE_CLEARED = 1;
const REVIEWER_RUN = 1;
const CALLS_OF_A_REVIEW = WORKSPACE_CLEARED + CALLS_OF_LOOKING_FOR_A_GUIDE + REVIEWER_RUN;
const ROUND_FORGOTTEN = 1;
const STREAM_PUT_ON_THE_TRUNK = 1;
const PASSED_FILES_COMPARED = 1;
const TRUNK_UNDER_HEAD_ASKED = 1;
const CALLS_THAT_LOOK_BEFORE_THE_LAST_GATES = STREAM_PUT_ON_THE_TRUNK + PASSED_FILES_COMPARED;
const COPY_WRITTEN = 1;
const GATES_RUN = 1;
const CALLS_OF_THE_LAST_ROUND =
  CALLS_THAT_LOOK_BEFORE_THE_LAST_GATES +
  ROUND_FORGOTTEN +
  CALLS_THAT_LOOK_BEFORE_THE_LAST_GATES +
  COPY_WRITTEN +
  GATES_RUN;
const CALLS_OF_GOING_BACK = CALLS_OF_A_LOCAL_ROUND + CALLS_OF_A_REMOTE_PASS;
const CHANGE_OFFERED = 1;
const RECORD_OPENED = 1;
const REBASED = 1;
const TRUNK_READ_AFTER_ENTRY = 1;
const CALLS_OF_THE_RECORD = CHANGE_OFFERED + RECORD_OPENED;
const CALLS_UP_TO_THE_APPROVAL = CALLS_OF_THE_STEP + CALLS_OF_A_REMOTE_PASS + CALLS_OF_A_REVIEW;
const CALLS_OF_THE_ENTRY = CALLS_OF_THE_RECORD + CALLS_FROM_THE_TRUNK_ON + TRUNK_READ_AFTER_ENTRY;

type Life = {
  readonly that: string;
  readonly calls: number;
  readonly answers: readonly ("passes" | "refuses")[];
  readonly play: (bench: EntryBench) => void;
};

function moveTrunkOnceUnderLastRound({ app: { world } }: EntryBench): void {
  const onGate = world.onGate;
  const { repository } = world.memory;
  world.onGate = (gate, seen, request) => {
    if (gate.name === "sandbox" && !repository.filesOf(repository.trunk).has("notes.txt"))
      repository.land("notes.txt", "from elsewhere\n");
    return onGate(gate, seen, request);
  };
}

function landNotesOnce({ app: { world } }: EntryBench): void {
  const { repository } = world.memory;
  if (!repository.filesOf(repository.trunk).has("notes.txt"))
    repository.land("notes.txt", "from elsewhere\n");
}

function whenReviewedFirst({ app: { world } }: EntryBench, act: () => void): void {
  const onReview = world.onReview;
  world.onReview = (request) => {
    world.onReview = onReview;
    act();
    return onReview(request);
  };
}

const lives: readonly Life[] = [
  {
    that: "passes",
    calls: CALLS_UP_TO_THE_APPROVAL + CALLS_OF_THE_LAST_ROUND + CALLS_OF_THE_ENTRY,
    answers: [],
    play: () => {},
  },
  {
    that: "refuses once",
    calls:
      2 * CALLS_UP_TO_THE_APPROVAL +
      2 * CALLS_OF_THE_LAST_ROUND +
      STEPS_LOOKED_UP +
      COMPARED_WITH_APPROVED +
      CALLS_OF_THE_ENTRY,
    answers: ["refuses"],
    play: () => {},
  },
  {
    that: "passes, and is asked again after a rebase",
    calls:
      CALLS_UP_TO_THE_APPROVAL +
      2 * CALLS_OF_THE_LAST_ROUND +
      CALLS_OF_THE_RECORD +
      REBASED +
      CALLS_OF_A_LOCAL_ROUND +
      CALLS_OF_A_REMOTE_PASS +
      CALLS_OF_THE_ENTRY,
    answers: [],
    play: moveTrunkOnceUnderLastRound,
  },
  {
    that: "passes, on a trunk that moved before the turn of the stream",
    calls:
      CALLS_UP_TO_THE_APPROVAL +
      STREAM_PUT_ON_THE_TRUNK +
      CALLS_OF_GOING_BACK +
      CALLS_OF_THE_LAST_ROUND +
      CALLS_OF_THE_ENTRY,
    answers: [],
    play: (bench) => whenReviewedFirst(bench, () => landNotesOnce(bench)),
  },
  {
    that: "passes, on a trunk that moved once its round was next",
    calls:
      CALLS_UP_TO_THE_APPROVAL +
      CALLS_THAT_LOOK_BEFORE_THE_LAST_GATES +
      ROUND_FORGOTTEN +
      STREAM_PUT_ON_THE_TRUNK +
      CALLS_OF_GOING_BACK +
      CALLS_OF_THE_LAST_ROUND +
      CALLS_OF_THE_ENTRY,
    answers: [],
    play: (bench) => beforeNextLastRound(bench.app, () => landNotesOnce(bench)),
  },
  {
    that: "passes, of files that the remote had not passed",
    calls:
      CALLS_UP_TO_THE_APPROVAL +
      CALLS_THAT_LOOK_BEFORE_THE_LAST_GATES +
      TRUNK_UNDER_HEAD_ASKED +
      CALLS_OF_GOING_BACK +
      CALLS_OF_THE_LAST_ROUND +
      CALLS_OF_THE_ENTRY,
    answers: [],
    play: (bench) =>
      whenReviewedFirst(bench, () => bench.app.world.memory.passedFiles.forgetPassedCommit(stream)),
  },
];

function refuseOnceByCommit({ app: { world } }: EntryBench): void {
  const onGate = world.onGate;
  world.onGate = (gate, seen, request) => {
    if (gate.name !== "sandbox") return onGate(gate, seen, request);
    const written = world.memory.read(request.workspace.path, `src/${stream}.ts`) ?? "";
    const isFirstTry = world.requests.filter(({ purpose }) => purpose === "implement").length === 1;
    return isFirstTry && written !== "" ? { kind: "refused", printed: "no" } : { kind: "passed" };
  };
}

describe.each(lives)("the process dying at any call, with a last gate that $that", (life) => {
  function begun() {
    const bench = benchWithEntryGate(life.answers, { store: new MemoryStore(), ids: sequentialIds("first") });
    life.play(bench);
    return bench;
  }

  it("dies at every call that the work makes: none is left out", async () => {
    const made = await callsIn(begun().app, async (living) => {
      await plan(living, stream, oneStep);
      await runUntilIdle(living);
    });
    expect(made).toBe(life.calls);
  });

  it.each(everyDeath(life.calls))(
    "at call $atCall, $moment it took effect: a new process asks the last gate of the very commit that enters, after its setup",
    async (death) => {
      const bench = begun();
      if (life.answers.length > 0) refuseOnceByCommit(bench);
      const { world, store, policy } = bench.app;
      const dying = mortal(bench.app, death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const project = bench.app.projects.all()[0];
      if (project === undefined) throw new Error("The bench has no project.");
      const { checks, records } = bench;
      const ids = sequentialIds("second");
      const survivor = testApplication({ world, store, policy, project, checks, records, ids });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toMatchObject({ status: "merged", commit: world.trunk });
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
      const history = (await historyOf(survivor, stream)).map(({ body }) => body);
      const entered = history.findLast((body) => body.type === "GatesPassed");
      expect(entered).toEqual({
        type: "GatesPassed",
        purpose: "entry",
        commit: world.trunk,
        gates: ["sandbox"],
        times: timesOfFakeGates("install", "sandbox"),
      });
      expect(history.filter(({ type }) => type === "GatesFailed")).toHaveLength(life.answers.length);
      const last = world.rounds.findLast((round) => namesOfGatesIn(round).includes("sandbox"));
      expect(namesOfGatesIn(last)).toEqual(["install", "sandbox"]);
    },
  );
});

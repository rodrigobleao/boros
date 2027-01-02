import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { DONE } from "../testing/endings.ts";
import { benchWithEntryGate, PROJECT_WITH_ENTRY_GATE, REFUSAL_AT_ENTRY } from "../testing/entry-gates.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { namesOfGatesIn } from "../testing/rehearsals.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";
import { timesOfFakeGates } from "../testing/times-of-gates.ts";

const SETUP_OF_A_RUN = "gates stream-1";
const UP_TO_THE_REVIEW = [
  "gates stream-1",
  "commit stream-1 step 0",
  "offer stream-1",
  "remote",
  "review stream-1 round 1",
];
const ONE_STEP_UP_TO_THE_REVIEW = [SETUP_OF_A_RUN, "run stream-1 step 0 attempt 1", ...UP_TO_THE_REVIEW];
const TIMES_OF_LAST_ROUND = timesOfFakeGates("install", "sandbox");
const LAST_ROUND = ["gates stream-1", "unheld gate"];
const RECORD = ["offer stream-1", "record"];
const ENTRY = [...RECORD, "merge stream-1"];

async function workOn(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

async function passedRoundsOf(app: TestApplication) {
  return (await historyOf(app, stream)).flatMap(({ body }) => (body.type === "GatesPassed" ? [body] : []));
}

function askedInLastRounds({ world }: TestApplication) {
  return world.rounds.filter((round) => namesOfGatesIn(round).includes("sandbox"));
}

describe("a gate that says it is unheld", () => {
  it("is asked last, after the remote and the review and before the record and the entry, and in no other round", async () => {
    const { app } = benchWithEntryGate();
    await workOn(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    expect(app.world.log).toEqual([...ONE_STEP_UP_TO_THE_REVIEW, ...LAST_ROUND, ...ENTRY]);
    expect(app.world.rounds.map(namesOfGatesIn)).toEqual([
      ["install"],
      ["install", "tests"],
      ["install", "sandbox"],
    ]);
    const rounds = await passedRoundsOf(app);
    expect(rounds.map(({ purpose, gates, remote }) => ({ purpose, gates, remote }))).toEqual([
      { purpose: "step", gates: ["tests"], remote: undefined },
      { purpose: "change", gates: ["tests"], remote: true },
      { purpose: "entry", gates: ["sandbox"], remote: undefined },
    ]);
    expect(rounds.at(-1)?.commit).toBe(app.world.trunk);
  });

  it("runs after the setup in a copy of the files of the sealed commit, is marked as unheld alone, and is told of no patch", async () => {
    const { app } = benchWithEntryGate();
    const { world } = app;
    const found: unknown[] = [];
    const onGate = world.onGate;
    world.onGate = (gate, seen, request) => {
      if (request.patch === undefined && request.gates.length > 1)
        found.push(world.memory.filesIn(request.workspace.path));
      return onGate(gate, seen, request);
    };
    world.onReview = ({ workspace }) => {
      world.memory.write(workspace.path, "left-by-the-reviewer.txt", "loose\n");
      return { verdict: "approve", findings: [] };
    };
    await workOn(app);

    const [round, ...others] = askedInLastRounds(app);
    expect(others).toEqual([]);
    expect(round).toStrictEqual({
      ref: { stream, id: expect.any(String) },
      workspace: { stream, path: "memory://stream-1/tree" },
      repository: PROJECT_WITH_ENTRY_GATE.repository,
      gates: [
        { name: "install", command: ["pnpm", "install"], timeoutMs: 300_000, certain: false },
        {
          name: "sandbox",
          command: ["pnpm", "check:sandbox"],
          timeoutMs: 300_000,
          certain: true,
          unheld: true,
        },
      ],
      environment: { STORE_DIR: "/caches/store" },
    });
    const sealed = world.memory.repository.filesOf(world.trunk);
    expect([...sealed.keys()]).toEqual(["src/stream-1.ts"]);
    expect(found).toEqual([sealed, sealed]);
  });

  it("keeps the change out of the trunk when it refuses, and the next run is told so and not of the remote", async () => {
    const { app, foldersOfUnheldGate } = benchWithEntryGate(["refuses"]);
    const { world } = app;
    const started = world.trunk;
    const trunkAtRun: string[] = [];
    world.onRun = () => {
      trunkAtRun.push(world.trunk);
      return DONE;
    };
    await workOn(app);

    expect(trunkAtRun).toEqual([started, started]);
    expect(world.log).toEqual([
      ...ONE_STEP_UP_TO_THE_REVIEW,
      ...LAST_ROUND,
      SETUP_OF_A_RUN,
      "run stream-1 step 0 attempt 2",
      ...UP_TO_THE_REVIEW,
      ...LAST_ROUND,
      ...ENTRY,
    ]);
    expect(foldersOfUnheldGate).toHaveLength(2);
    const refusals = (await historyOf(app, stream)).filter(({ body }) => body.type === "GatesFailed");
    expect(refusals.map(({ body }) => body)).toEqual([
      {
        type: "GatesFailed",
        purpose: "entry",
        ...REFUSAL_AT_ENTRY,
        writtenBySteps: [0],
        times: TIMES_OF_LAST_ROUND,
      },
    ]);
    const { opening, followUp } = world.requests.findLast(({ purpose }) => purpose === "implement")
      ?.brief ?? { opening: "" };
    const told = [
      "Every step of this request was done and committed. Then the last gates before the trunk, which run on the machine of boros with no sandbox and are not among the checks of this step, judged the whole change, and the check sandbox refused it. The end of what the check printed:",
      REFUSAL_AT_ENTRY.detail,
      "The steps of the whole change, each one done and committed:",
      "1. Add the model",
    ].join("\n");
    expect(opening).toContain(told);
    expect(followUp).toContain(told);
    expect(`${opening}${followUp}`).not.toContain("the checks at the project's remote judged");
  });

  it("is asked again before its refusal counts when it does not say that it is certain", async () => {
    const [unheld, ...held] = PROJECT_WITH_ENTRY_GATE.gates;
    const gates = [{ ...unheld, certain: false }, ...held];
    const project = ProjectConfigSchema.parse({ ...PROJECT_WITH_ENTRY_GATE, gates });
    const { app, foldersOfUnheldGate } = benchWithEntryGate(["refuses"], { project });
    await workOn(app);

    const types = (await historyOf(app, stream)).map(({ body }) => body.type);
    expect(types).toContain("GatesAskedAgain");
    expect(types).not.toContain("GatesFailed");
    expect(foldersOfUnheldGate).toHaveLength(2);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  });

  it.each(["sandbox", "install"])(
    "parks the stream as any gate does when the command %s of its round could not run",
    async (gate) => {
      const { app } = benchWithEntryGate();
      const onGate = app.world.onGate;
      app.world.onGate = (asked, seen, request) =>
        asked.name === gate && namesOfGatesIn(request).includes("sandbox")
          ? { kind: "ended_by_signal", exitCode: null, printed: "no memory" }
          : onGate(asked, seen, request);
      await workOn(app);

      const history = await historyOf(app, stream);
      expect(history.at(-2)?.body).toEqual({
        type: "GatesCouldNotRun",
        purpose: "entry",
        gate,
        detail: "ended by a signal, with no exit code\nno memory",
        times: gate === "install" ? timesOfFakeGates("install") : TIMES_OF_LAST_ROUND,
      });
      expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "could_not_run" });
    },
  );

  it("is asked again after a rebase, of the new commit, before the entry", async () => {
    const { app } = benchWithEntryGate();
    const { world } = app;
    const onGate = world.onGate;
    let hasTrunkMoved = false;
    world.onGate = (gate, seen, request) => {
      if (gate.name === "sandbox" && !hasTrunkMoved) {
        hasTrunkMoved = true;
        world.memory.repository.land("notes.txt", "from elsewhere\n");
      }
      return onGate(gate, seen, request);
    };
    await workOn(app);

    const entered = (await passedRoundsOf(app)).filter(({ purpose }) => purpose === "entry");
    expect(entered).toHaveLength(2);
    expect(entered[0]?.commit).not.toBe(entered[1]?.commit);
    expect(entered[1]?.commit).toBe(world.trunk);
    expect(world.log).toEqual([
      ...ONE_STEP_UP_TO_THE_REVIEW,
      ...LAST_ROUND,
      ...RECORD,
      "gates stream-1",
      "offer stream-1",
      "remote",
      ...LAST_ROUND,
      ...ENTRY,
    ]);
    const held = (await passedRoundsOf(app)).filter(({ purpose }) => purpose === "integration");
    expect(held.map(({ gates }) => gates)).toEqual([["tests"]]);
  });

  it("is asked only after its owner let in a change that waited for it, and not before", async () => {
    const { app, foldersOfUnheldGate } = benchWithEntryGate();
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await workOn(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(foldersOfUnheldGate).toEqual([]);

    await tell(app, stream, { type: "AuthorizeStream" });
    await runUntilIdle(app);
    expect(foldersOfUnheldGate).toHaveLength(1);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  });

  it("is asked, with the ones that passed, when the project names one more for a commit whose last gates passed", async () => {
    const { app, checks } = benchWithEntryGate();
    app.world.onIntegrate = () => {
      throw new Error("The remote is away.");
    };
    await workOn(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });

    app.world.onIntegrate = () => undefined;
    const another = { name: "disk", command: ["check-the-disk"], unheld: true };
    const gates = [...PROJECT_WITH_ENTRY_GATE.gates, another];
    const project = ProjectConfigSchema.parse({ ...PROJECT_WITH_ENTRY_GATE, gates });
    const { store, world, ids, policy } = app;
    const later = testApplication({ store, world, ids, policy, checks, project });
    await tell(later, stream, { type: "ResumeStream" });
    await runUntilIdle(later);

    const entered = (await passedRoundsOf(later)).filter(({ purpose }) => purpose === "entry");
    expect(entered.map((round) => round.gates)).toEqual([["sandbox"], ["sandbox", "disk"]]);
    expect(entered.map(({ commit }) => commit)).toEqual([world.trunk, world.trunk]);
  });

  it("is not asked again for a commit that it passed, when only the entry has to be tried again", async () => {
    const { app, foldersOfUnheldGate } = benchWithEntryGate();
    let tries = 0;
    app.world.onIntegrate = () => {
      if (++tries === 1) throw new Error("The remote is away.");
      return undefined;
    };
    await workOn(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
    expect(tries).toBe(2);
    expect(foldersOfUnheldGate).toHaveLength(1);
  });

  it("passes a stream that waits for it when the project no longer names one, with nothing run", async () => {
    const { app, checks } = benchWithEntryGate();
    const onGate = app.world.onGate;
    app.world.onGate = (gate, seen, request) =>
      gate.name === "sandbox"
        ? { kind: "ended_by_signal", exitCode: null, printed: "" }
        : onGate(gate, seen, request);
    await workOn(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "proving" } });

    const { store, world, ids, policy } = app;
    const rounds = world.rounds.length;
    const gates = PROJECT_WITH_ENTRY_GATE.gates.filter(({ unheld }) => !unheld);
    const project = ProjectConfigSchema.parse({ ...PROJECT_WITH_ENTRY_GATE, gates });
    const later = testApplication({ store, world, ids, policy, checks, project });
    await tell(later, stream, { type: "ResumeStream" });
    await runUntilIdle(later);
    expect(await statusOf(later, stream)).toMatchObject({ status: "merged" });
    expect(world.rounds).toHaveLength(rounds);
    expect((await passedRoundsOf(later)).at(-1)).toEqual({
      type: "GatesPassed",
      purpose: "entry",
      gates: [],
    });
  });
});

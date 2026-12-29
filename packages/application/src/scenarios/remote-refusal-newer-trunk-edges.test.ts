import { type GateOutcome, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { DONE, type FakeEnding } from "../testing/endings.ts";
import { benchWithEntryGate } from "../testing/entry-gates.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import { basesOfRuns, EVERY_CHANGE_IS_READ, replantings, runsOfSteps } from "../testing/newer-trunk.ts";
import {
  changeGreeting,
  eventsOfStream,
  landOnce,
  PAGE,
  PARTS_OF_SHOP,
  REFUSED_BY_TEXT,
  shopWhoseTrunk,
} from "../testing/refused-on-newer-trunk.ts";
import { oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";

const MOVED = "The trunk took other work since, and what the check refused may come from what it holds now.";
const PUT_ON_THE_TRUNK = "The work is in this folder, put on top of the trunk as it is now.";
const NOTES = "docs/notes.md";
const LATER = "docs/later.md";
const REFUSED: GateOutcome = { kind: "failed", gate: "mutation", detail: `${PAGE}:1: survived` };
const PASSED: GateOutcome = { kind: "passed" };

function textsToldToRun(app: TestApplication, run: number): string[] {
  const { opening = "", followUp = "" } = runsOfSteps(app).at(run)?.brief ?? {};
  return [opening, followUp];
}

const refusedPurposes = async (app: TestApplication) =>
  (await eventsOfStream(app)).flatMap((body) => (body.type === "GatesFailed" ? [body.purpose] : []));

type OnTop = {
  readonly refusedBy: "a check at the remote" | "a gate of this machine";
  readonly trunkMovesAgain: "elsewhere" | "on the same line" | "not at all";
};

async function refuseOnTopOfMovedTrunk({ refusedBy, trunkMovesAgain }: OnTop) {
  const shop = shopWhoseTrunk("stays");
  const { world, checks } = shop;
  world.onReview = () => {
    landOnce(world, NOTES, "from elsewhere\n");
    return { verdict: "approve", findings: [] };
  };
  const isRefusedOnTop = (files: ReadonlyMap<string, string>) =>
    files.has(NOTES) && files.get(PAGE) === "the page\n";
  const moveAgain = () => {
    if (trunkMovesAgain === "elsewhere") landOnce(world, LATER, "later\n");
    if (trunkMovesAgain === "on the same line") landOnce(world, PAGE, "their page\n");
  };
  const run = world.onRun;
  world.onRun = (request) => {
    const ending = run(request);
    if (request.attempt > 1) world.memory.write(request.workspace.path, PAGE, "the page, mended\n");
    return ending;
  };
  checks.onChecks = (commit) => {
    if (refusedBy !== "a check at the remote") return PASSED;
    if (!isRefusedOnTop(world.memory.repository.filesOf(commit))) return PASSED;
    moveAgain();
    return REFUSED;
  };
  world.onGates = ({ workspace }) => {
    if (refusedBy !== "a gate of this machine") return PASSED;
    if (!isRefusedOnTop(world.memory.filesIn(workspace.path) ?? new Map())) return PASSED;
    moveAgain();
    return { ...REFUSED, certain: true };
  };
  const app = testApplication({ ...PARTS_OF_SHOP, world, checks });
  await changeGreeting(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  expect((await refusedPurposes(app))[0]).toBe("integration");
  return { app, told: textsToldToRun(app, 2) };
}

const STEPS = "1. Add the model\n2. Add the endpoint\n";
const BEFORE = "Then the trunk took other work and moved under it, and the work was put on top of the trunk";
const PASS_ON_TOP =
  "It is in this folder, on top of the trunk. Make the work pass the checks on top of the trunk as it is now, and keep what the trunk did.";
const BOTH = "Where both changed the same lines, the file holds both versions, between lines that start with";

describe("a stream that was put on top of a trunk that moved, and refused there", () => {
  it("is put on the trunk once more when that moved again and a check at the remote refused, and hears once that it moved", async () => {
    const { app, told } = await refuseOnTopOfMovedTrunk({
      refusedBy: "a check at the remote",
      trunkMovesAgain: "elsewhere",
    });

    expect(replantings(app)).toEqual(["replant stream-1"]);
    for (const text of told) {
      expect(text).toContain(`${BEFORE} as it was then, with no clash of lines. There the check mutation`);
      expect(text).toContain(`each one done:\n${STEPS}No commit holds the work of these steps now.`);
      expect(text).toContain("changed the files they are in:\n2. Add the endpoint\nYou may mend");
      expect(text).toContain(`\n${PASS_ON_TOP}\n\nEnd with your report`);
      expect(text.split("trunk took other work")).toHaveLength(2);
    }
  });

  it("is told which lines hold the marks when the trunk moved again on the same lines", async () => {
    const { app, told } = await refuseOnTopOfMovedTrunk({
      refusedBy: "a check at the remote",
      trunkMovesAgain: "on the same line",
    });

    expect(replantings(app)).toEqual(["replant stream-1"]);
    for (const text of told) {
      expect(text).toContain(`${BEFORE} as it was then,`);
      expect(text).toContain(`\n${PASS_ON_TOP}\n${BOTH}`);
      expect(text).toContain("\nsrc/page.ts, line 1: <<<<<<< the trunk\nsrc/page.ts, line 5: >>>>>>>");
      expect(text.split("trunk took other work")).toHaveLength(2);
    }
  });

  it.each<OnTop>([
    { refusedBy: "a check at the remote", trunkMovesAgain: "not at all" },
    { refusedBy: "a gate of this machine", trunkMovesAgain: "elsewhere" },
  ])(
    "keeps its folder and its words when $refusedBy refused it and the trunk moved again $trunkMovesAgain",
    async (how) => {
      const { app, told } = await refuseOnTopOfMovedTrunk(how);

      expect(replantings(app)).toEqual([]);
      for (const text of told) {
        expect(text).toContain(
          "work was put on top of the trunk as it is now, with no clash of lines. There the check mutation",
        );
        expect(text).toContain(`${PASS_ON_TOP}\n\nEnd with your report`);
        expect(text).not.toContain("No commit holds");
      }
    },
  );
});

describe("a whole change that the last gates before the trunk refuse, on this machine", () => {
  it("is mended where it stands, also when the trunk moved since, and is told of no move", async () => {
    const { app } = benchWithEntryGate(["refuses"]);
    const { world } = app;
    const { onGate } = world;
    world.onGate = (gate, seen, request) => {
      if (gate.name === "sandbox") landOnce(world, NOTES, "from elsewhere\n");
      return onGate(gate, seen, request);
    };
    const notesAtStart: (string | undefined)[] = [];
    world.onRun = ({ workspace }) => {
      notesAtStart.push(world.memory.read(workspace.path, NOTES));
      return DONE;
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await refusedPurposes(app)).toEqual(["entry"]);
    expect(notesAtStart).toEqual([undefined, undefined]);
    expect(replantings(app)).toEqual([]);
    const [opening] = textsToldToRun(app, 1);
    expect(opening).toContain("See the work of all of them with: git diff main...HEAD");
    expect(opening).not.toContain("trunk took other work");
  });
});

describe("a run that goes on after the one that was put on the newer trunk for a check at the remote", () => {
  async function secondRunEnds(ending: FakeEnding, usage = {}) {
    const clock = handClock();
    const { world, checks } = shopWhoseTrunk("gains a test");
    const { usage: usual, onRun } = world;
    const pagesAtStart: (string | undefined)[] = [];
    world.onRun = async (request) => {
      const { path } = request.workspace;
      pagesAtStart.push(world.memory.read(path, PAGE));
      const isRepair = pagesAtStart.length === 3;
      world.usage = isRepair ? { ...usual, ...usage } : usual;
      const done = await onRun(request);
      if (!isRepair) return done;
      world.memory.write(path, PAGE, "half of the repair\n");
      landOnce(world, LATER, "later\n");
      return ending;
    };
    const app = testApplication({ ...PARTS_OF_SHOP, world, checks, clock });
    await changeGreeting(app);
    if ((await statusOf(app, stream)).status === "parked") await tell(app, stream, { type: "ResumeStream" });
    clock.advance(1_000 * 60_000);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    return { app, pageAtLastStart: pagesAtStart.at(-1), bases: await basesOfRuns(app) };
  }

  it.each<[string, FakeEnding]>([
    ["was cut short", { kind: "postponed", why: "Out of quota." }],
    [
      "something outside stopped",
      { kind: "answered", answer: { status: "outside", summary: "The disk is full." } },
    ],
  ])(
    "keeps what is in the folder when that one %s, also once the trunk moved again",
    async (_how, ending) => {
      const { app, pageAtLastStart, bases } = await secondRunEnds(ending);

      expect(replantings(app)).toEqual(["replant stream-1"]);
      expect(pageAtLastStart).toBe("half of the repair\n");
      expect(bases.at(-1)).toBe(bases.at(-2));
      expect(bases.at(-1)).not.toBe(bases[0]);
      expect(textsToldToRun(app, -1)[0]).toContain(`${MOVED}\n${PUT_ON_THE_TRUNK}\n\n`);
    },
  );

  it("is put on the trunk of that moment when that one ended before its agent had a turn", async () => {
    const { app, pageAtLastStart, bases } = await secondRunEnds(
      { kind: "failed", why: "No key." },
      { turns: 0 },
    );

    expect(replantings(app)).toEqual(["replant stream-1", "replant stream-1"]);
    expect(pageAtLastStart).toBe("the page\n");
    expect(new Set(bases).size).toBe(3);
    expect(textsToldToRun(app, -1)[0]).toContain(`${MOVED}\n${PUT_ON_THE_TRUNK}\n\n`);
  });
});

describe("a change whose steps became one commit when it was put on the newer trunk", () => {
  const FOUR_TRIES = PolicySchema.parse({ ...EVERY_CHANGE_IS_READ, maxAttemptsPerStep: 4 });
  const ONE_COMMIT =
    "The work of these steps was one commit when the check judged it, so boros cannot tell which of them wrote the lines that the refusal names.\nYou may mend";

  it("is not said to have a step that wrote the lines of its next refusal, which no trunk moved for", async () => {
    const { world, checks } = shopWhoseTrunk("gains a test");
    const { onChecks } = checks;
    checks.onChecks = (commit) =>
      checks.judged.length === 2 ? { ...REFUSED, detail: REFUSED_BY_TEXT } : onChecks(commit);
    const app = testApplication({ ...PARTS_OF_SHOP, policy: FOUR_TRIES, world, checks });
    await changeGreeting(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const refusals = (await eventsOfStream(app)).filter(({ type }) => type === "GatesFailed");
    expect(refusals.map((body) => ("writtenBySteps" in body ? body.writtenBySteps : undefined))).toEqual([
      [0],
      undefined,
    ]);
    expect(replantings(app)).toEqual(["replant stream-1"]);
    for (const text of textsToldToRun(app, -1)) {
      expect(text).toContain(`See the work of all of them with: git diff main...HEAD\n${ONE_COMMIT}`);
      expect(text).not.toContain("trunk took other work");
    }
  });

  it("is not said to have one either when the last gates before the trunk refuse it", async () => {
    const { world, checks } = shopWhoseTrunk("gains a test");
    const { app } = benchWithEntryGate([], { world, checks, policy: FOUR_TRIES });
    const { onGate } = world;
    let isRefusedAtEntry = false;
    world.onGate = (gate, seen, request) => {
      if (gate.name !== "sandbox" || isRefusedAtEntry) return onGate(gate, seen, request);
      isRefusedAtEntry = true;
      return { kind: "refused", printed: REFUSED_BY_TEXT };
    };
    await changeGreeting(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(replantings(app)).toEqual(["replant stream-1"]);
    const refusals = (await eventsOfStream(app)).filter(({ type }) => type === "GatesFailed");
    expect(refusals).toEqual([
      expect.objectContaining({ purpose: "change", writtenBySteps: [0] }),
      expect.not.objectContaining({ writtenBySteps: expect.anything() }),
    ]);
    expect(refusals[1]).toMatchObject({ purpose: "entry", detail: REFUSED_BY_TEXT });
    expect(textsToldToRun(app, -1)[0]).toContain(ONE_COMMIT);
  });

  it("is still said to have its one step behind them when its plan has one step", async () => {
    const { world, checks } = shopWhoseTrunk("stays");
    const { onRun } = world;
    world.onRun = async (request) => {
      const ending = await onRun(request);
      landOnce(world, NOTES, "from elsewhere\n");
      return ending;
    };
    checks.onChecks = () => (checks.judged.length <= 2 ? { ...REFUSED, detail: REFUSED_BY_TEXT } : PASSED);
    const app = testApplication({ ...PARTS_OF_SHOP, policy: FOUR_TRIES, world, checks });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const refusals = (await eventsOfStream(app)).filter(({ type }) => type === "GatesFailed");
    expect(replantings(app)).toEqual(["replant stream-1"]);
    expect(refusals).toEqual([
      expect.objectContaining({ writtenBySteps: [0] }),
      expect.objectContaining({ writtenBySteps: [0] }),
    ]);
  });
});

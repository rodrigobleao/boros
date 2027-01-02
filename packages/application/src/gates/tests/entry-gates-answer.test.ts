import { CommitIdSchema, EffectIdSchema, EffectSchema, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { benchWithEntryGate, PROJECT_WITH_ENTRY_GATE } from "../../testing/entry-gates.ts";
import { namesOfGatesIn } from "../../testing/rehearsals.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { historyOfBodies } from "../../testing/stored.ts";
import { carryOutEntryGates, havePassedAtEntry } from "../carry-out-entry-gates.ts";
import type { EndingOfRound } from "../gate-runner.ts";

const NAMED_LINE = "src/stream-1.ts:1: refused";

async function answerLastRoundWith(ending: EndingOfRound) {
  const { app } = benchWithEntryGate();
  const { world } = app;
  const lookUp = vi.spyOn(world, "stepsThatWroteLines");
  const runRound = world.runRound.bind(world);
  let isAnswered = false;
  world.runRound = (request) => {
    if (isAnswered || !namesOfGatesIn(request).includes("sandbox")) return runRound(request);
    isAnswered = true;
    return Promise.resolve(ending);
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return { bodies, lookUp, state: await statusOf(app, stream) };
}

describe("what the last round before the trunk answers", () => {
  it("is cut to the length of a report when a gate printed more, and goes back to a run", async () => {
    const detail = `${NAMED_LINE}\n${"x".repeat(MAX_GATE_DETAIL_CHARS)}`;
    const { bodies, lookUp, state } = await answerLastRoundWith({
      kind: "failed",
      gate: "sandbox",
      detail,
      indexInRound: 1,
      ranOutOfTime: false,
      times: [],
    });
    const refusal = bodies.find((body) => body.type === "GatesFailed");
    expect(refusal).toMatchObject({ purpose: "entry", gate: "sandbox", writtenBySteps: [0] });
    expect(lookUp).toHaveBeenCalledTimes(1);
    expect(refusal?.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(refusal?.detail.startsWith(`${NAMED_LINE}\n`)).toBe(true);
    expect(state).toMatchObject({ status: "merged" });
  });

  it("looks up no step for a gate that could not run, whatever line it named", async () => {
    const { bodies, lookUp } = await answerLastRoundWith({
      kind: "could_not_run",
      gate: "sandbox",
      detail: NAMED_LINE,
      indexInRound: 1,
      ranOutOfTime: false,
      times: [],
    });
    expect(bodies.at(-2)).toEqual({
      type: "GatesCouldNotRun",
      purpose: "entry",
      gate: "sandbox",
      detail: NAMED_LINE,
    });
    expect(lookUp).not.toHaveBeenCalled();
  });

  it("is that the stream no longer waits for it, with nothing started, when it does not", async () => {
    const { app } = benchWithEntryGate();
    await plan(app, stream, oneStep);
    const { organization, id: project } = PROJECT_WITH_ENTRY_GATE;
    const asked: PendingEffect = {
      id: EffectIdSchema.parse("last-round"),
      stream,
      origin: { organization, project },
      effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "entry" }),
    };
    await expect(carryOutEntryGates(app, PROJECT_WITH_ENTRY_GATE, asked)).rejects.toThrow(
      "The stream stream-1 no longer waits for its last gates before the trunk.",
    );
    expect(app.world.rounds).toEqual([]);
  });
});

it("a held gate is asked for in a round as it was before a gate could say that it is unheld", async () => {
  const { app } = benchWithEntryGate();
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const ofStep = app.world.rounds.find((round) => namesOfGatesIn(round).includes("tests"));
  expect(ofStep?.gates).toStrictEqual([
    { name: "install", command: ["pnpm", "install"], timeoutMs: 300_000, certain: false },
    { name: "tests", command: ["run-the-tests"], timeoutMs: 300_000, certain: false },
  ]);
});

describe("whether the last gates passed a commit", () => {
  const passed = {
    type: "GatesPassed",
    purpose: "entry",
    commit: "a".repeat(40),
    gates: ["sandbox", "disk"],
  };

  it.each([
    ["yes, when a round of that purpose named them all of it", passed, true],
    ["yes, when that round had one more", { ...passed, gates: ["sandbox", "disk", "clock"] }, true],
    ["no, when it had one less", { ...passed, gates: ["sandbox"] }, false],
    ["no, when the log does not name its gates", { ...passed, gates: undefined }, false],
    ["no, when it was of another commit", { ...passed, commit: "b".repeat(40) }, false],
    ["no, when the round had another purpose", { ...passed, purpose: "integration" }, false],
  ])("is %s", (_answer, round, havePassed) => {
    const history = historyOfBodies("stream-1", [[1, round]]);
    const commit = CommitIdSchema.parse("a".repeat(40));
    expect(havePassedAtEntry(history, commit, ["sandbox", "disk"])).toBe(havePassed);
  });
});

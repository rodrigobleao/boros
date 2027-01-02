import type { LostStartKeptByJob } from "../agent/lost-start.ts";
import type { GateRequest, Work } from "../ports.ts";
import { GateSpecSchema } from "../project/project.ts";
import { FakeWorld } from "./fakes.ts";
import {
  EXIT_CODE_OF_LOST_START,
  type ProcessLeftRunning,
  type WayToLoseStart,
} from "./left-by-work-contract.ts";
import { TEXT_WITH_KEY } from "./printed-keys.ts";
import { until } from "./requests.ts";
import { runRequest } from "./runtime-contract.ts";
import { describeUnderWay } from "./under-way-contract.ts";
import type { LeftRunning } from "./work-outside.ts";

function processOf(left: Pick<LeftRunning, "isRunning">): ProcessLeftRunning {
  return { isRunning: () => left.isRunning, untilGone: () => until(() => !left.isRunning) };
}

const ENDING_OF_EACH_WAY: Readonly<Record<WayToLoseStart, LostStartKeptByJob["ending"]>> = {
  exits_with_code: { kind: "exit_code", exitCode: EXIT_CODE_OF_LOST_START },
  killed_by_signal: { kind: "signal", signal: "SIGKILL" },
  ends_with_no_boros: { kind: "not_known" },
};

const TWO_GATES = ["lint", "tests"].map((name) => GateSpecSchema.parse({ name, command: [name] }));

function roundNamedBy({ ref }: Work, gates: GateRequest["gates"]): GateRequest {
  const workspace = { stream: ref.stream, path: `memory://${ref.stream}` };
  return { ref, workspace, repository: "/repositories/shop.git", gates, environment: {} };
}

describeUnderWay("the world in memory", () => {
  const world = new FakeWorld();
  const leftBy = new Map<Work, LeftRunning>();
  let timesRun = 0;
  // A run that goes on until something ends it.
  world.onRun = () => new Promise(() => {});
  return {
    underWay: world,
    async start({ kind, ref }) {
      const workspace = { stream: ref.stream, path: `memory://${ref.stream}` };
      if (kind === "run") {
        // Nobody waits for the run: it is under way as soon as it was asked for, or it was refused.
        const running = world.start({ ...runRequest({ path: workspace.path }), run: ref, workspace });
        running.catch(() => undefined);
        await Promise.race([running, Promise.resolve()]);
        return;
      }
      // The gates of this world run at once: what goes on is what a boros that died left under way.
      await world.runRound({
        ref,
        workspace,
        repository: "/repositories/shop.git",
        gates: [],
        environment: {},
      });
      world.left.push({ kind, ref });
    },
    again: () => world,
    async carryOutToItsEnd(work) {
      const { kind, ref } = work;
      world.onGate = () => {
        timesRun += 1;
        return { kind: "passed" };
      };
      world.onSession = () => {
        timesRun += 1;
        return { kind: "answered", answer: "done" };
      };
      if (kind === "gates")
        return { answer: await world.runRound(roundNamedBy(work, TWO_GATES.slice(0, 1))), timesRun };
      const path = `memory://${ref.stream}`;
      const request = { ...runRequest({ path }), run: ref, workspace: { stream: ref.stream, path } };
      return { answer: (await world.resume(ref)) ?? (await world.start(request)), timesRun };
    },
    async startThatLeavesProcess(work) {
      world.left.push(work);
      if (work.kind === "run") world.temporaryFolders.makeEmptyFor(work.ref);
      const left = world.processesLeft.leave(work);
      leftBy.set(work, left);
      return processOf(left);
    },
    async killWithNobodyWaiting(work) {
      world.left = world.left.filter((each) => each !== work);
      const left = leftBy.get(work);
      if (left !== undefined) left.lost = { ending: { kind: "not_known" } };
    },
    async loseStartThatPrintsKey(work, way) {
      const life = { lastAliveAtMs: 1_800_000_000_000, ranForMs: 3_422_250 };
      world.processesLeft.loseStart(work, {
        ending: ENDING_OF_EACH_WAY[way],
        ...life,
        outputEnd: TEXT_WITH_KEY,
      });
    },
    startProcessOfNoJob: async () => processOf({ isRunning: true }),
    async makeImpossibleToEnd(work) {
      const left = leftBy.get(work);
      if (left === undefined) throw new Error("The work left nothing.");
      left.whyItCannotBeEnded = "They do not end.";
    },
    async leaveFromTwoGatesAndProbe(round) {
      world.onGate = () => {
        world.processesLeft.leave(round);
        return { kind: "passed" };
      };
      await world.runRound(roundNamedBy(round, TWO_GATES));
      world.processesLeft.leave(round);
      world.processesLeft.endAfterWork(round);
    },
    async askRoundForOtherGates(round) {
      world.onGate = () => ({ kind: "passed" });
      await world.runRound(roundNamedBy(round, TWO_GATES.toReversed()));
    },
    leaveUnderNamesOfNoStream: async () => [processOf(world.processesLeft.leave(undefined))],
    hasTemporaryFolder: ({ ref }) =>
      world.temporaryFolders.namesIn(world.temporaryFolders.folderOf(ref)) !== undefined,
  };
});

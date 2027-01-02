import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing } from "../agent/closing.ts";
import type { RunRequest } from "../agent/run-contract.ts";
import { handClock } from "../testing/clocks.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import {
  followUpsOfRuns,
  losesStarts,
  openingsOfRuns,
  type WayToLose,
  worldWhoseStarts,
} from "../testing/lost-runs.ts";
import { runsOfSteps } from "../testing/newer-trunk.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";

const CUT_SHORT_HERE =
  "An earlier run of this step was cut short. Part of its work may be in this folder: look at what changed before you go on.";
const GO_ON =
  "You were cut short. Part of the work may be in this folder: look at what changed, and go on with the step from there.";

type Lives = {
  readonly lost: readonly number[];
  readonly way?: WayToLose;
  readonly silent?: readonly number[];
  readonly gone?: readonly string[];
  readonly refused?: boolean;
  readonly serve?: (app: TestApplication) => TestApplication;
};

async function carryOut({ lost, way, silent = [], gone = [], refused = false, serve = (app) => app }: Lives) {
  const clock = handClock();
  const { world } = losesStarts(lost, way);
  const app = serve(testApplication({ world, clock }));
  const startOf = ({ purpose }: RunRequest) => (purpose === "implement" ? runsOfSteps(app).length : 0);
  world.sessionSaidIn = (request) => {
    const start = startOf(request);
    if (silent.includes(start)) return undefined;
    const { session } = request;
    return session === undefined || gone.includes(session) ? `session-${start}` : session;
  };
  if (refused)
    world.onGate = () =>
      runsOfSteps(app).length === 1 ? { kind: "refused", printed: "unused import" } : { kind: "passed" };
  await plan(app, stream, oneStep);
  await runPastPauses(app, clock);
  for (const _ of lost) {
    if ((await statusOf(app, stream)).status !== "parked") break;
    await tell(app, stream, { type: "ResumeStream" });
    await runPastPauses(app, clock);
  }
  expect((await statusOf(app, stream)).status).toBe("merged");
  return { app, pickedUp: runsOfSteps(app).map(({ session }) => session) };
}

describe("the session of a run of a step whose job was lost", () => {
  it("is picked up by the start after a first run that was lost, which is told that it was cut short", async () => {
    const { app, pickedUp } = await carryOut({ lost: [1, 2] });
    expect(pickedUp).toEqual([undefined, "session-1", "session-1"]);
    for (const followUp of followUpsOfRuns(app).slice(1)) expect(followUp).toContain(GO_ON);
    expect(openingsOfRuns(app)[1]).toContain(CUT_SHORT_HERE);
  });

  it("is picked up too by a boros that gives its long waits up once it closes", async () => {
    const { pickedUp } = await carryOut({
      lost: [1],
      serve: (app) => ({ ...app, runtime: giveUpLongWaitsOnClosing(app, new Closing()).runtime }),
    });
    expect(pickedUp).toEqual([undefined, "session-1"]);
  });

  it("is a new one in the folder that was kept when the lost start died before it said one", async () => {
    const { app, pickedUp } = await carryOut({ lost: [1, 2], silent: [1] });
    expect(pickedUp).toEqual([undefined, undefined, "session-2"]);
    expect(openingsOfRuns(app)[1]).toContain(CUT_SHORT_HERE);
  });

  it("is still the one of the start before when a start died before it said one", async () => {
    const { pickedUp } = await carryOut({ lost: [1, 2], silent: [2] });
    expect(pickedUp).toEqual([undefined, "session-1", "session-1"]);
  });

  it("is the one that began in place of a session that was gone", async () => {
    const { pickedUp } = await carryOut({ lost: [1, 2], gone: ["session-1"] });
    expect(pickedUp).toEqual([undefined, "session-1", "session-2"]);
  });

  it("is the one that the effect names until a lost start says another", async () => {
    const silent = await carryOut({ lost: [2], silent: [2], refused: true });
    expect(silent.pickedUp).toEqual([undefined, "session-1", "session-1"]);
    const gone = await carryOut({ lost: [2], gone: ["session-1"], refused: true });
    expect(gone.pickedUp).toEqual([undefined, "session-1", "session-2"]);
  });

  it("is none at the clean start, and that of the clean start after it", async () => {
    const { pickedUp } = await carryOut({ lost: [1, 2, 3, 4] });
    expect(pickedUp).toEqual([undefined, "session-1", "session-1", undefined, "session-4"]);
  });

  it("is never one from before the clean start when that start dies before it says its own", async () => {
    const { pickedUp } = await carryOut({ lost: [1, 2, 3, 4], silent: [4] });
    expect(pickedUp).toEqual([undefined, "session-1", "session-1", undefined, undefined]);
  });
});

describe("the session of a clean start within one effect, in the folder that kept another", () => {
  it.each([
    { how: "that says its own", isSilent: false, after: "session-2" },
    { how: "that dies before it says its own", isSilent: true, after: undefined },
  ])("does not bring the one before back after a start $how", async ({ isSilent, after }) => {
    const clock = handClock();
    const { world } = worldWhoseStarts(({ start, losesIt }) => {
      if (start === 1) losesIt("killed", "killed", "killed");
      return start === 2 ? losesIt("killed") : undefined;
    });
    const app = testApplication({ world, clock });
    world.sessionSaidIn = ({ session }) => {
      const start = runsOfSteps(app).length;
      return isSilent && start === 2 ? undefined : (session ?? `session-${start}`);
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect((await statusOf(app, stream)).status).toBe("merged");

    const runs = runsOfSteps(app);
    expect(new Set(runs.map(({ run }) => run.id)).size).toBe(1);
    expect(runs.map(({ session }) => session)).toEqual([undefined, undefined, after]);
  });
});

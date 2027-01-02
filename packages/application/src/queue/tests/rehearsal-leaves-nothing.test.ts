import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Application, GateRequest } from "../../ports.ts";
import { waitForEver } from "../../testing/closing-boros.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../../testing/fakes.ts";
import type { FakeGate } from "../../testing/gate-rounds.ts";
import {
  BOTH_WAYS_TO_HOLD_GATES,
  hasWorkspace,
  leftByRehearsalsIn,
  NOTHING_LEFT,
  REHEARSED,
  REHEARSED_IN_CONTAINER,
} from "../../testing/rehearsals.ts";
import { until } from "../../testing/requests.ts";
import { rehearseTrunk } from "../rehearsal.ts";

const TWO_ROUNDS_FORGOTTEN = 2;
const WORKSPACE_DISCARDED = 1;
const CALLS_OF_A_CLEANING = TWO_ROUNDS_FORGOTTEN + WORKSPACE_DISCARDED;
const WORKSPACE_MADE = 1;
const SETUP_RUN = 1;
const CANDIDATE_TAKEN = 1;
const TREE_EXPORTED = 1;
const GATES_RUN = 1;
const EVIDENCE_ASKED = 1;
const CALLS_BEFORE_THE_LAST_CLEANING =
  CALLS_OF_A_CLEANING +
  WORKSPACE_MADE +
  SETUP_RUN +
  CANDIDATE_TAKEN +
  TREE_EXPORTED +
  GATES_RUN +
  EVIDENCE_ASKED;
const CALLS_OF_A_REHEARSAL = CALLS_BEFORE_THE_LAST_CLEANING + CALLS_OF_A_CLEANING;

const REFUSED: FakeGate = { kind: "refused", printed: "1 failed" };

function worldWhoseLastGateRefuses(): FakeWorld {
  const world = new FakeWorld();
  world.onGate = ({ name }) => (name === "tests" ? REFUSED : { kind: "passed" });
  return world;
}

function failingAtCall(
  app: TestApplication,
  failing: number,
): Pick<Application, "workspaces" | "gates" | "ids"> {
  let calls = 0;
  const readMember = (port: object, name: string | symbol): unknown => {
    const member: unknown = Reflect.get(port, name);
    if (typeof member !== "function") return member;
    return async (...given: unknown[]) => {
      calls += 1;
      if (calls === failing) throw new Error(`The call ${failing} failed.`);
      return member.apply(port, given);
    };
  };
  const failOnce = <Port extends object>(port: Port): Port =>
    new Proxy(port, { get: (target, name) => readMember(target, name) });
  return { workspaces: failOnce(app.workspaces), gates: failOnce(app.gates), ids: app.ids };
}

const numbersFrom = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

describe("what a rehearsal leaves behind", () => {
  it.each(BOTH_WAYS_TO_HOLD_GATES)(
    "is nothing after a pass, a failure or a gate that could not run, $held",
    async ({ project }) => {
      const app = testApplication({ project });
      const { world } = app;
      expect(await rehearseTrunk(app, project)).toEqual({ kind: "passed", cleaning: NOTHING_LEFT });
      expect(await leftByRehearsalsIn(app)).toEqual([]);

      world.onGate = ({ name }) => (name === "tests" ? REFUSED : { kind: "passed" });
      expect(await rehearseTrunk(app, project)).toMatchObject({ evidence: { kind: "failed" } });
      expect(await leftByRehearsalsIn(app)).toEqual([]);

      const evidence = {
        gate: "tests",
        ending: { kind: "never_started", why: "ENOENT" },
        firstLines: "",
      } as const;
      world.evidenceOfFailedGate = async () => ({ ...evidence, kind: "could_not_run" });
      expect(await rehearseTrunk(app, project)).toMatchObject({ evidence: { kind: "could_not_run" } });
      expect(await leftByRehearsalsIn(app)).toEqual([]);
    },
  );

  it.each(numbersFrom(1, CALLS_BEFORE_THE_LAST_CLEANING))(
    "is nothing when the call %i of a port fails, which is an answer and no exception",
    async (failing) => {
      const app = testApplication({ project: REHEARSED_IN_CONTAINER, world: worldWhoseLastGateRefuses() });
      const answer = await rehearseTrunk(failingAtCall(app, failing), REHEARSED_IN_CONTAINER);

      expect(answer).toMatchObject({ why: `The call ${failing} failed.`, cleaning: NOTHING_LEFT });
      expect(await leftByRehearsalsIn(app)).toEqual([]);
    },
  );

  it.each(numbersFrom(1, CALLS_OF_A_CLEANING))(
    "begins no round when the call %i, which clears what an earlier one left, fails",
    async (failing) => {
      const app = testApplication({ project: REHEARSED_IN_CONTAINER });
      expect(await rehearseTrunk(failingAtCall(app, failing), REHEARSED_IN_CONTAINER)).toEqual({
        kind: "not_made_ready",
        missing: "clean start",
        why: `The call ${failing} failed.`,
        cleaning: NOTHING_LEFT,
      });
      expect(app.world.opened).toEqual([]);
    },
  );

  it.each(numbersFrom(CALLS_BEFORE_THE_LAST_CLEANING + 1, CALLS_OF_A_REHEARSAL))(
    "is told when the call %i, of the cleaning, fails, beside the gate that failed, and the next one clears it",
    async (failing) => {
      const app = testApplication({ project: REHEARSED_IN_CONTAINER, world: worldWhoseLastGateRefuses() });
      expect(await rehearseTrunk(failingAtCall(app, failing), REHEARSED_IN_CONTAINER)).toMatchObject({
        kind: "command_did_not_pass",
        part: "gates",
        evidence: { gate: "tests", firstLines: "1 failed" },
        cleaning: { kind: "left_behind", why: `The call ${failing} failed.` },
      });
      expect(await leftByRehearsalsIn(app)).not.toEqual([]);

      await rehearseTrunk(app, REHEARSED_IN_CONTAINER);
      expect(await leftByRehearsalsIn(app)).toEqual([]);
    },
  );

  it("is told with every reason when more than one part of it cannot be taken away", async () => {
    const app = testApplication({ project: REHEARSED });
    app.world.onGate = () => {
      app.world.forgetRound = ({ id }) => Promise.reject(new Error(`The round ${id} is held.`));
      app.world.discard = () => Promise.reject(new Error("The workspace is held."));
      return { kind: "passed" };
    };
    const answer = await rehearseTrunk(app, REHEARSED);
    expect(answer.kind).toBe("passed");
    expect(answer).toMatchObject({
      cleaning: {
        kind: "left_behind",
        why: expect.stringMatching(
          /^The round rehearsal-\S+ is held\.\nThe round rehearsal-\S+ is held\.\nThe workspace is held\.$/,
        ),
      },
    });
  });
});

describe("what a rehearsal finds of one whose process died", () => {
  it("is what a process leaves that dies at every call that a rehearsal makes: none is left out", async () => {
    const app = testApplication({ project: REHEARSED_IN_CONTAINER, world: worldWhoseLastGateRefuses() });
    const calls = await callsIn(app, (counted) => rehearseTrunk(counted, REHEARSED_IN_CONTAINER));
    expect(calls).toBe(CALLS_OF_A_REHEARSAL);
  });

  it.each(everyDeath(CALLS_OF_A_REHEARSAL))(
    "is cleared first when it died at call $atCall, $moment it took effect: every command runs anew, on the trunk as it is now",
    async (death) => {
      const app = testApplication({ project: REHEARSED_IN_CONTAINER, world: worldWhoseLastGateRefuses() });
      const { world } = app;
      const dying = mortal(app, death);
      void rehearseTrunk(dying.app, REHEARSED_IN_CONTAINER);
      await dying.died;
      await dying.atRest();

      world.memory.repository.land("landed.txt", "since then\n");
      const ran: string[] = [];
      world.onGate = ({ name }, _seen, { workspace, inContainer }) => {
        const landed = world.memory.read(inContainer?.tree ?? workspace.path, "landed.txt");
        ran.push(`${name}: ${landed}`);
        return { kind: "passed" };
      };
      expect(await rehearseTrunk(app, REHEARSED_IN_CONTAINER)).toEqual({
        kind: "passed",
        cleaning: NOTHING_LEFT,
      });
      expect(ran).toEqual(["install: since then\n", "lint: since then\n", "tests: since then\n"]);
      expect(await leftByRehearsalsIn(app)).toEqual([]);
    },
  );

  it("is ended when it is a command that is still under way", async () => {
    const app = testApplication({ project: REHEARSED });
    const { world } = app;
    const walkRound = world.onGates;
    world.onGates = () => new Promise(() => {});
    const { evidenceOfFailedGate, forgetRound } = world;
    const startRoundAndDie = (request: GateRequest) => {
      void world.runRound(request).catch(() => {});
      return waitForEver();
    };
    const gates = { runRound: startRoundAndDie, evidenceOfFailedGate, forgetRound };
    void rehearseTrunk({ ...app, gates }, REHEARSED);
    await until(() => world.rounds.length === 1);
    expect(await world.list()).toEqual([{ kind: "gates", ref: world.rounds[0]?.ref }]);

    world.onGates = walkRound;
    expect(await rehearseTrunk(app, REHEARSED)).toEqual({ kind: "passed", cleaning: NOTHING_LEFT });
    expect(await world.list()).toEqual([]);
  });
});

describe("a stream of the project that is rehearsed", () => {
  it("keeps its workspace and its loose work, whatever a person called it, and no agent is asked anything", async () => {
    const app = testApplication({ project: REHEARSED });
    const { world } = app;
    const streams = ["trunk-rehearsal", "rehearsal", "rehearsal-shop"].map((name) =>
      StreamIdSchema.parse(name),
    );
    for (const stream of streams) {
      const { path } = await app.workspaces.prepare(REHEARSED, stream);
      world.memory.write(path, "notes.txt", "left by a run\n");
    }
    await rehearseTrunk(app, REHEARSED);

    for (const stream of streams) {
      expect(await hasWorkspace(world, stream)).toBe(true);
      expect(world.memory.read(`memory://${stream}`, "notes.txt")).toBe("left by a run\n");
    }
    expect(world.requests).toEqual([]);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual([]);
  });
});

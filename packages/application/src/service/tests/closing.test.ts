import { type CommitId, type GateOutcome, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import type { IsWaitGivenUp } from "../../agent/closing.ts";
import type { TrunkJudgement } from "../../gates/remote-checks.ts";
import type { WorkStore, WorkspaceRef } from "../../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../../project/project.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { FakeChecks } from "../../testing/checks.ts";
import {
  listTroubles,
  readStoredWork,
  startBorosThatCloses,
  waitForEver,
} from "../../testing/closing-boros.ts";
import { type FakeEnding, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream, until } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { runUntilIdle } from "../run.ts";

const DONE: FakeEnding = { kind: "succeeded", summary: "done" };

class ChecksWaitedForOnce extends FakeChecks {
  readonly askedWith: (IsWaitGivenUp | undefined)[] = [];
  private readonly waitsFor: "change" | "trunk";

  constructor(waitsFor: "change" | "trunk") {
    super();
    this.waitsFor = waitsFor;
  }

  private isWaitedFor(asked: "change" | "trunk", isGivenUp?: IsWaitGivenUp): boolean {
    if (asked !== this.waitsFor) return false;
    this.askedWith.push(isGivenUp);
    return this.askedWith.length === 1;
  }

  override async judge(
    project: ProjectConfig,
    commit: CommitId,
    isGivenUp?: IsWaitGivenUp,
  ): Promise<GateOutcome> {
    return this.isWaitedFor("change", isGivenUp) ? waitForEver() : super.judge(project, commit);
  }

  override async judgeTrunk(
    _project: ProjectConfig,
    _commit: CommitId,
    isGivenUp?: IsWaitGivenUp,
  ): Promise<TrunkJudgement> {
    return this.isWaitedFor("trunk", isGivenUp) ? waitForEver() : { kind: "passed" };
  }
}

function waitForRun() {
  const app = testApplication({});
  const run = Promise.withResolvers<FakeEnding>();
  app.world.onRun = () => run.promise;
  return {
    app,
    isWaitedFor: () => app.world.requests.length === 1,
    endWorkOutside: () => run.resolve(DONE),
  };
}

function waitForGates() {
  const app = testApplication({});
  const { onGates } = app.world;
  app.world.onGates = waitForEver;
  return {
    app,
    isWaitedFor: () => app.world.rounds.length === 1,
    endWorkOutside: () => {
      app.world.onGates = onGates;
    },
  };
}

function waitForChecks(waitsFor: "change" | "trunk") {
  const checks = new ChecksWaitedForOnce(waitsFor);
  const app = testApplication({ checks, project: PROJECT_CHECKED_ONCE_WHOLE });
  return { app, checks, isWaitedFor: () => checks.askedWith.length === 1, endWorkOutside: () => {} };
}

function holdCommits(app: TestApplication) {
  const seal = app.world.seal.bind(app.world);
  const held: (() => void)[] = [];
  app.world.seal = async (...asked) => {
    const letGo = Promise.withResolvers<void>();
    held.push(letGo.resolve);
    await letGo.promise;
    return seal(...asked);
  };
  return held;
}

const listCommits = ({ world }: TestApplication) => world.log.filter((line) => line.startsWith("commit"));

describe("a boros that closes while it waits for work that goes on without it", () => {
  it.each([
    ["a run", waitForRun],
    ["a round of gates", waitForGates],
    ["the checks of a change at the remote", () => waitForChecks("change")],
    ["the checks of the trunk at the remote", () => waitForChecks("trunk")],
  ])("gives up the wait for %s and records nothing of it, and the next one goes on", async (_, wait) => {
    const { app, isWaitedFor, endWorkOutside } = wait();
    const troubles = new RecordedTroubles();
    const whenIdle = vi.fn();
    const lookForProcesses = vi.spyOn(app.world, "processesEndedAfterWork");
    await plan(app, stream, oneStep);
    const { seen, beginToClose } = startBorosThatCloses({ ...app, troubles }, { whenIdle });
    await until(isWaitedFor);
    const before = await readStoredWork(app);
    expect(before.pending).toHaveLength(1);
    const looksBefore = lookForProcesses.mock.calls.length;

    await beginToClose();

    expect(await readStoredWork(app)).toEqual(before);
    expect(listTroubles(troubles)).toEqual([]);
    expect(lookForProcesses).toHaveBeenCalledTimes(looksBefore);
    expect(whenIdle).not.toHaveBeenCalled();
    expect(seen).not.toContain("idle");

    endWorkOutside();
    expect(await readStoredWork(app)).toEqual(before);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await readStoredWork(app)).pending).toEqual([]);
    expect(app.world.requests).toHaveLength(1);
    expect(listCommits(app)).toHaveLength(1);
  });

  it.each(["change", "trunk"] as const)(
    "tells the checks of the %s that nobody waits any more",
    async (judged) => {
      const { app, checks, isWaitedFor } = waitForChecks(judged);
      await plan(app, stream, oneStep);
      const { beginToClose } = startBorosThatCloses(app);
      await until(isWaitedFor);
      const [isGivenUp] = checks.askedWith;
      expect(isGivenUp?.()).toBe(false);

      await beginToClose();

      expect(isGivenUp?.()).toBe(true);
    },
  );

  it("starts no other gate of the round, and the next one runs the gates that are left", async () => {
    const [tests] = TEST_PROJECT.gates;
    const gates = [{ name: "lint", command: ["run-the-linter"] }, tests];
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, gates });
    const app = testApplication({ project });
    await plan(app, stream, oneStep);
    const { working, beginToClose } = startBorosThatCloses(app);
    const ran: string[] = [];
    app.world.onGate = ({ name }) => {
      ran.push(name);
      if (name === "lint") void beginToClose();
      return { kind: "passed" };
    };

    await working;
    expect(ran).toEqual(["lint"]);

    await runUntilIdle(app);
    expect(ran).toEqual(["lint", "tests"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("starts no run when it was still making its workspace ready", async () => {
    const app = testApplication({});
    const { prepare } = app.world;
    const ready = Promise.withResolvers<void>();
    app.world.prepare = async (...asked): Promise<WorkspaceRef> => {
      await ready.promise;
      return prepare(...asked);
    };
    await plan(app, stream, oneStep);
    const { hasEnded, beginToClose } = startBorosThatCloses(app);
    await letWorkSettle();
    const before = await readStoredWork(app);

    const closing = beginToClose();
    await letWorkSettle();
    expect(hasEnded()).toBe(false);
    ready.resolve();
    await closing;

    expect(app.world.opened).toEqual([`prepare ${stream}`]);
    expect(app.world.requests).toEqual([]);
    expect(await readStoredWork(app)).toEqual(before);
  });
});

describe("a boros that closes while something short is under way", () => {
  it("lets a commit end and records it, in a pass of its own, and takes up nothing after it", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ troubles });
    const held = holdCommits(app);
    await plan(app, stream, oneStep);
    const { seen, hasEnded, beginToClose } = startBorosThatCloses(app);
    await until(() => held.length === 1);
    await letWorkSettle();
    const passesBefore = seen.length;

    const closing = beginToClose();
    await letWorkSettle();
    expect(hasEnded()).toBe(false);
    expect(seen.slice(passesBefore)).toEqual(["began", "ended", "began"]);
    held[0]?.();
    await closing;

    expect(seen.slice(passesBefore)).toEqual(["began", "ended", "began", "ended"]);
    expect((await statusOf(app, stream)).status).toBe("assessing");
    expect(app.world.log).not.toContain(`merge ${stream}`);
    expect(listTroubles(troubles)).toEqual([]);

    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.requests).toHaveLength(1);
    expect(listCommits(app)).toHaveLength(1);
  });

  it("tells that a commit could not be recorded, and still waits for the other one", async () => {
    const memory = new MemoryStore();
    const state = { isBroken: false };
    const store: WorkStore = {
      close: () => memory.close(),
      transaction: (work) =>
        state.isBroken ? Promise.reject(new Error("The store is gone.")) : memory.transaction(work),
    };
    const troubles = new RecordedTroubles();
    const app = testApplication({ store, troubles });
    const held = holdCommits(app);
    await plan(app, stream, oneStep);
    await plan(app, StreamIdSchema.parse("stream-2"), oneStep);
    const { hasEnded, beginToClose } = startBorosThatCloses(app);
    await until(() => held.length === 2);

    const closing = beginToClose();
    await letWorkSettle();
    state.isBroken = true;
    held[0]?.();
    await letWorkSettle();
    expect(hasEnded()).toBe(false);
    state.isBroken = false;
    held[1]?.();
    await closing;

    expect(listTroubles(troubles)).toEqual([{ about: "the work", wrong: ["The store is gone."] }]);
    const states = await Promise.all([
      statusOf(app, stream),
      statusOf(app, StreamIdSchema.parse("stream-2")),
    ]);
    expect(states.map(({ status }) => status).sort()).toEqual(["assessing", "sealing"]);
  });
});

import { EffectIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { subjectThatMayWorkAgain } from "../log/troubles.ts";
import { callsIn, everyDeath, mortal } from "./deaths.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "./fakes.ts";
import { waitingRequest } from "./inbox.ts";
import { stream } from "./requests.ts";
import { runRequest } from "./runtime-contract.ts";
import { RecordedTroubles } from "./troubles.ts";

/**
 * Whether a call came back. The world of these tests answers without waiting for anything outside,
 * so a call that has not come back after many turns of the event loop never will.
 */
async function outcomeOf(call: Promise<unknown>): Promise<"returned" | "never returned"> {
  let returned = false;
  void call.then(
    () => {
      returned = true;
    },
    () => {
      returned = true;
    },
  );
  for (let turn = 0; turn < 100; turn++) await Promise.resolve();
  return returned ? "returned" : "never returned";
}

const label = { ask: 1, step: 0, attempt: 1, title: "Add the model" };
const round = EffectIdSchema.parse("round-1");
const AT_THE_FIRST_CALL = { atCall: 1, moment: "before" } as const;

type Call = (app: TestApplication) => Promise<unknown>;

const counted: [string, Call][] = [
  ["starting a run", (app) => app.runtime.start(runRequest({ path: "/w" }))],
  ["making a workspace ready", (app) => app.workspaces.prepare(TEST_PROJECT, stream)],
  ["opening a workspace again", (app) => app.workspaces.reopen(TEST_PROJECT, stream)],
  ["replanting a stream", (app) => app.workspaces.replant(TEST_PROJECT, stream)],
  ["putting all the work of a stream on the trunk", (app) => app.workspaces.putOnTrunk(TEST_PROJECT, stream)],
  [
    "asking which commit of the trunk is under a workspace",
    (app) => app.workspaces.trunkCommitUnder(TEST_PROJECT, stream),
  ],
  ["taking a candidate", (app) => app.workspaces.candidate(TEST_PROJECT, stream, round)],
  ["copying a candidate", (app) => app.workspaces.export(TEST_PROJECT, stream, app.world.trunk)],
  [
    "looking for the round that the remote holds",
    (app) => app.workspaces.findOfferedRound(TEST_PROJECT, stream, app.world.trunk),
  ],
  [
    "putting a candidate on the trunk",
    (app) => app.workspaces.onTrunk(TEST_PROJECT, stream, app.world.trunk),
  ],
  [
    "comparing with the files that passed the remote checks",
    (app) => app.workspaces.hasFilesPassedByRemoteChecks(TEST_PROJECT, stream, app.world.trunk),
  ],
  [
    "keeping the files that passed the remote checks",
    (app) => app.workspaces.keepFilesPassedByRemoteChecks(TEST_PROJECT, stream, app.world.trunk),
  ],
  ["offering a candidate", (app) => app.workspaces.offer(TEST_PROJECT, stream, app.world.trunk)],
  ["sealing a step", (app) => app.workspaces.seal(TEST_PROJECT, stream, label)],
  [
    "putting a stream on top of the trunk",
    (app) => app.workspaces.putOnTopOfTrunk(TEST_PROJECT, stream, app.world.trunk),
  ],
  [
    "putting the own commits of a stream on top of a commit",
    (app) =>
      app.workspaces.putOwnCommitsOnTopOf(TEST_PROJECT, stream, app.world.trunk, {
        kind: "commit",
        commit: app.world.trunk,
      }),
  ],
  [
    "taking a stream back to its own commits",
    (app) => app.workspaces.takeBackToOwnCommits(TEST_PROJECT, stream),
  ],
  [
    "moving the trunk to the last of a batch",
    (app) => app.workspaces.moveTrunkToLastOfBatch(TEST_PROJECT, stream, app.world.trunk),
  ],
  ["entering the trunk", (app) => app.workspaces.integrate(TEST_PROJECT, stream, app.world.trunk)],
  ["shelving a workspace", (app) => app.workspaces.shelve(TEST_PROJECT, stream)],
  ["running the gates", (app) => app.gates.runRound(gatesOf(app))],
  ["ending a piece of work", (app) => app.underWay.stop({ kind: "run", ref: { stream, id: round } })],
  ["ending what ended work left running", (app) => app.underWay.endProcessesLeftByEndedWork()],
  ["telling that a stream is over", (app) => app.notifier.announce(TEST_PROJECT, noticeOf(app))],
  ["telling that a request was taken", (app) => app.inbox.acknowledge(TEST_PROJECT, waitingRequest(1))],
  ["asking the checks at the remote", (app) => app.checks.judge(TEST_PROJECT, app.world.trunk)],
  ["asking the checks about the trunk", (app) => app.checks.judgeTrunk(TEST_PROJECT, app.world.trunk)],
];

/** The calls that are no moment of death: the ones that only read, and a transaction of the store. */
const notCounted: [string, Call][] = [
  ["a transaction of the store", (app) => app.store.transaction((tx) => tx.streams())],
  ["a transaction that reads the open streams", (app) => app.store.transaction((tx) => tx.openStreams())],
  [
    "a transaction that says whether a stream is open",
    (app) => app.store.transaction((tx) => tx.setOpen(stream, false)),
  ],
  ["asking whether a run started", (app) => app.runtime.resume({ stream, id: round })],
  ["locating a workspace", (app) => app.workspaces.locate(TEST_PROJECT, stream)],
  ["reading the marks that are left", (app) => app.workspaces.marksLeft(TEST_PROJECT, stream)],
  ["asking which candidate is kept", (app) => app.workspaces.keptCandidate(TEST_PROJECT, stream)],
  ["reading what a commit changed", (app) => app.workspaces.changes(TEST_PROJECT, stream, app.world.trunk)],
  ["reading what a candidate adds", (app) => app.workspaces.added(TEST_PROJECT, stream, app.world.trunk)],
  ["making a map", (app) => app.codeMap.describe(mapOf())],
  ["listing what is under way", (app) => app.underWay.list()],
  ["listing the runs under way of a stream", (app) => app.underWay.listRunsUnderWayOfStream(stream)],
  [
    "asking what was ended after a piece of work",
    (app) => app.underWay.processesEndedAfterWork({ kind: "run", ref: { stream, id: round } }),
  ],
  ["reading the inbox", (app) => app.inbox.waiting(TEST_PROJECT)],
];

function gatesOf(app: TestApplication) {
  const ref = { stream, id: round };
  return {
    ref,
    repository: TEST_PROJECT.repository,
    workspace: { stream, path: "/w" },
    gates: [],
    environment: app.projects.all()[0]?.environment ?? {},
  };
}

function mapOf() {
  return { project: TEST_PROJECT, workspace: { stream, path: "/w" }, maxChars: 100 };
}

function noticeOf(app: TestApplication) {
  return {
    id: round,
    organization: TEST_PROJECT.organization,
    project: TEST_PROJECT.id,
    stream,
    ending: "merged" as const,
    sessions: 1,
    usage: app.world.usage,
    at: app.clock.now(),
  };
}

describe("a process that dies at a call to the outside world", () => {
  it("never gets the answer of that call, and the world saw it only if it died after", async () => {
    const before = mortal(testApplication({}), { atCall: 1, moment: "before" });
    expect(await outcomeOf(before.app.runtime.start(runRequest({ path: "/w" })))).toBe("never returned");
    expect(before.app.world.requests).toHaveLength(0);

    const after = mortal(testApplication({}), { atCall: 1, moment: "after" });
    expect(await outcomeOf(after.app.runtime.start(runRequest({ path: "/w" })))).toBe("never returned");
    expect(after.app.world.requests).toHaveLength(1);
  });

  it.each(counted)("may die at %s", async (_what, call) => {
    const dying = mortal(testApplication({}), AT_THE_FIRST_CALL);
    expect(await outcomeOf(call(dying.app))).toBe("never returned");
  });

  it.each(notCounted)("does not die at %s, which is no moment of death", async (_what, call) => {
    const dying = mortal(testApplication({}), AT_THE_FIRST_CALL);
    expect(await outcomeOf(call(dying.app))).toBe("returned");
    // The first call that counts is still to come.
    expect(await outcomeOf(dying.app.workspaces.prepare(TEST_PROJECT, stream))).toBe("never returned");
  });

  it("may die at a method that a port got since, and at a port that the application got, with nobody naming them", async () => {
    const app = testApplication({});
    const sent: string[] = [];
    const grown = {
      ...app,
      checks: {
        judge: app.checks.judge,
        judgeTrunk: app.checks.judgeTrunk,
        readJobsOfCommit: app.checks.readJobsOfCommit,
        listScheduledChecks: app.checks.listScheduledChecks,
        forget: async (what: string) => sent.push(`forgot ${what}`),
      },
      mail: { send: async (what: string) => sent.push(`sent ${what}`) },
    };

    const atAMethod = mortal(grown, { atCall: 1, moment: "after" });
    expect(await outcomeOf(atAMethod.app.checks.forget("a check"))).toBe("never returned");
    const atAPort = mortal(grown, AT_THE_FIRST_CALL);
    expect(await outcomeOf(atAPort.app.mail.send("a letter"))).toBe("never returned");
    expect(sent).toEqual(["forgot a check"]);
  });

  it("calls nothing more once it is dead, counted or not, and records nothing more", async () => {
    const app = testApplication({});
    const dying = mortal(app, AT_THE_FIRST_CALL);
    void dying.app.workspaces.seal(TEST_PROJECT, stream, label);
    await dying.died;

    for (const [, call] of [...counted, ...notCounted]) {
      expect(await outcomeOf(call(dying.app))).toBe("never returned");
    }
    expect(app.world.opened).toEqual([]);
    expect(app.world.requests).toEqual([]);
    expect(app.world.maps).toEqual([]);
  });

  it("leaves what it had asked for to end, well or not, before it is at rest, and records nothing of it", async () => {
    const app = testApplication({});
    let end: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      end = resolve;
    });
    // The runs of two other streams are under way. One of them will end badly.
    app.world.onRun = async (request) => {
      await held;
      if (request.run.id === "run-that-fails") throw new Error("The agent could not be reached.");
      return { kind: "succeeded", summary: "done" };
    };
    const dying = mortal(app, { atCall: 3, moment: "before" });
    const run = dying.app.runtime.start(runRequest({ path: "/w", id: "run-of-another-stream" }));
    const failing = dying.app.runtime.start(runRequest({ path: "/w", id: "run-that-fails" }));
    const recorded = run.then(() => dying.app.store.transaction((tx) => tx.streams()));
    void dying.app.workspaces.seal(TEST_PROJECT, stream, label);
    await dying.died;

    let rested = false;
    const rest = dying.atRest().then(() => {
      rested = true;
    });
    expect(await outcomeOf(rest)).toBe("never returned");
    expect(rested).toBe(false);

    end();
    await rest;
    expect((await run).session).toBe("session-of-run-of-another-stream");
    await expect(failing).rejects.toThrow("The agent could not be reached.");
    expect(await outcomeOf(recorded)).toBe("never returned");
  });

  it("tells a trouble at once while it lives, which is no moment of death, and tells none once it is dead", async () => {
    const troubles = new RecordedTroubles();
    const dying = mortal(testApplication({ troubles }), AT_THE_FIRST_CALL);
    expect(
      dying.app.troubles.tell(subjectThatMayWorkAgain("the work"), ["The map could not be made."]),
    ).toBeUndefined();
    expect(troubles.told).toEqual([{ about: "the work", wrong: ["The map could not be made."] }]);

    void dying.app.workspaces.seal(TEST_PROJECT, stream, label);
    await dying.died;
    dying.app.troubles.tell(subjectThatMayWorkAgain("the work"), []);
    expect(troubles.told).toHaveLength(1);
  });

  it("still reads its clock, its ids and its projects, which answer at once from its own memory", async () => {
    const app = testApplication({});
    const dying = mortal(app, AT_THE_FIRST_CALL);
    void dying.app.workspaces.seal(TEST_PROJECT, stream, label);
    await dying.died;

    expect(dying.app.clock.now()).toBe(1_000);
    expect(dying.app.ids.next()).toBe("id-1");
    expect(dying.app.projects.find(TEST_PROJECT.id)).toBe(TEST_PROJECT);
    expect(dying.app.policy).toEqual(app.policy);
    expect(dying.app.world.log).toBe(app.world.log);
  });

  it("goes on as usual until the call it dies at, and gives each call what it was called with", async () => {
    const dying = mortal(testApplication({}), { atCall: 3, moment: "before" });
    expect(await dying.app.workspaces.prepare(TEST_PROJECT, stream)).toEqual({
      stream,
      path: "memory://stream-1",
    });
    const report = await dying.app.runtime.start(runRequest({ path: "/w", id: "run-7" }));
    expect(report.session).toBe("session-of-run-7");
    expect(await outcomeOf(dying.app.workspaces.seal(TEST_PROJECT, stream, label))).toBe("never returned");
  });
});

describe("the moments at which a process may die", () => {
  it("are two for each call of the work: before it took effect, and after", () => {
    expect(everyDeath(2)).toEqual([
      { atCall: 1, moment: "before" },
      { atCall: 1, moment: "after" },
      { atCall: 2, moment: "before" },
      { atCall: 2, moment: "after" },
    ]);
  });

  it("are counted by living through the work: the calls that count, and no other", async () => {
    const app = testApplication({});
    const calls = await callsIn(app, async (living) => {
      await living.workspaces.prepare(TEST_PROJECT, stream);
      await living.workspaces.locate(TEST_PROJECT, stream);
      await living.store.transaction((tx) => tx.streams());
      await living.workspaces.seal(TEST_PROJECT, stream, label);
      await living.notifier.announce(TEST_PROJECT, noticeOf(living));
    });

    expect(calls).toBe(3);
    expect(app.world.opened).toEqual(["prepare stream-1"]);
    expect(app.world.notices).toHaveLength(1);
  });
});

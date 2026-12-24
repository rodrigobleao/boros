import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { recordTextOf } from "./change-text.ts";
import { ProjectConfigSchema } from "./project.ts";
import { runUntilIdle } from "./run.ts";
import { sequentialIds } from "./testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "./testing/deaths.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { FakeRecords } from "./testing/records.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const recorded = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote,
  pullRequests: { repository: "acme/shop" },
});

const ABOUT = "the record of the stream stream-1 at the forge";

/** A stream that is in the trunk of a world, as its state says it. */
const merged = (world: FakeWorld) => ({
  status: "merged",
  commit: world.trunk,
  trunk: { kind: "asked", reading: 1 },
});

/** Works on one request of a project, with a forge that records as a test says. */
async function delivered(project = recorded, records = new FakeRecords()) {
  const troubles = new RecordedTroubles();
  const app = testApplication({ project, records, troubles });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return { app, records, troubles };
}

describe("the record of a change at the forge of its project", () => {
  it("is not asked for by a project that names none: nothing is taken to any remote", async () => {
    const { app, records, troubles } = await delivered(TEST_PROJECT);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(records.asked).toEqual([]);
    expect(app.world.log.filter((line) => line.startsWith("offer"))).toEqual([]);
    expect(troubles.told).toEqual([]);
  });

  it("is opened right before the trunk takes the change, from the branch that holds the verified commit", async () => {
    const { app, records, troubles } = await delivered();

    expect(await statusOf(app, stream)).toEqual({
      ...merged(app.world),
      record: FakeRecords.placeOf(stream),
    });
    expect(app.world.log.slice(-2)).toEqual(["offer stream-1", "merge stream-1"]);
    expect(app.world.candidates.offered).toEqual([app.world.trunk]);
    // The log as it was when the record was asked for: where it is seen and the trunk taking it came after.
    const history = (await historyOf(app, stream)).slice(0, -2);
    expect(records.asked).toEqual([
      {
        stream,
        commit: app.world.trunk,
        head: "boros/checks/stream-1",
        base: "main",
        ...recordTextOf(recorded, stream, history),
        openedBy: "plan-stream-1",
      },
    ]);
    expect(records.asked[0]?.body).toContain("1. `Add the model`");
    expect(troubles.told).toEqual([{ about: ABOUT, wrong: [] }]);
  });

  it("is opened onto the branch that is the trunk at the remote, when the project names one", async () => {
    const elsewhere = ProjectConfigSchema.parse({ ...recorded, remote: { ...remote, branch: "release" } });
    const { records } = await delivered(elsewhere);

    expect(records.asked.map((record) => record.base)).toEqual(["release"]);
  });

  it("answers where it is seen, and is one for a stream however many times it is asked for", async () => {
    const { records } = await delivered();
    const [record] = records.asked;
    if (!record) throw new Error("No record was asked for.");

    expect(await records.open(recorded, { ...record, title: "Sell more books" })).toStrictEqual({
      address: "https://forge.test/records/stream-1",
    });
    expect([...records.held.values()]).toEqual([{ ...record, title: "Sell more books" }]);
  });

  it("stops no stream when the forge refuses it: the change enters, and the trouble is told", async () => {
    const records = new FakeRecords();
    records.onOpen = () => {
      throw new Error("GitHub answered 403 to POST /repos/acme/shop/pulls");
    };
    const { app, troubles } = await delivered(recorded, records);

    expect(await statusOf(app, stream)).toEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(records.asked).toHaveLength(1);
    expect(troubles.told).toEqual([
      {
        about: ABOUT,
        wrong: [
          "The change of the stream stream-1 goes on to the trunk, and its record at the forge could not be opened or brought up to date. GitHub answered 403 to POST /repos/acme/shop/pulls",
        ],
      },
    ]);
  });

  it("stops no stream when the remote does not take the commit for it: no record is asked for, and the trouble is told", async () => {
    const records = new FakeRecords();
    const troubles = new RecordedTroubles();
    const app = testApplication({ project: recorded, records, troubles });
    app.world.offer = async () => {
      throw new Error("The remote is away.");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(records.asked).toEqual([]);
    expect(troubles.told).toMatchObject([
      { about: ABOUT, wrong: [expect.stringMatching(/ The remote is away\.$/)] },
    ]);
  });

  it("is brought up to date when the trunk left the stream behind and its commit changed", async () => {
    const records = new FakeRecords();
    const app = testApplication({ project: recorded, records });
    const other = StreamIdSchema.parse("stream-2");
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, other)).toEqual({ ...merged(app.world), record: FakeRecords.placeOf(other) });
    const late = records.asked.filter((record) => record.stream === other);
    expect(late).toHaveLength(2);
    expect(late[0]?.commit).not.toBe(late[1]?.commit);
    // The forge holds one record for the stream, of the commit that entered.
    expect(records.held.size).toBe(2);
    expect(records.held.get(other)?.commit).toBe(app.world.trunk);
  });
});

/**
 * The work on one step of a project that records its changes, call by call: the workspace made
 * ready, the run, the candidate, the gates and the commit. Then the verified commit is offered to
 * the remote, the record is opened, the trunk takes the commit, and the notice follows.
 */
const CALLS = 9;
const OFFER = 6;
const OPEN = 7;
const TRUNK = 8;

describe("the process dying at any call, in a project that records its changes", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const app = testApplication({ project: recorded });
    const made = await callsIn(app, async (living) => {
      await plan(living, stream, oneStep);
      await runUntilIdle(living);
    });
    expect(made).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process takes the stream to the trunk once, with one record of the commit that entered",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const records = new FakeRecords();
      const parts = { store, world, records, project: recorded };
      const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        ...merged(world),
        record: FakeRecords.placeOf(stream),
      });
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
      expect([...records.held.values()].map((record) => record.commit)).toEqual([world.trunk]);
      // The order to enter is carried out again only by a process that finds it still to be
      // reported, and then the same commit is offered and recorded again, which changes nothing.
      const died = (call: number, moment: string) => death.atCall === call && death.moment === moment;
      const recordedAgain = died(OPEN, "after") || death.atCall === TRUNK;
      const offeredAgain = died(OFFER, "after") || death.atCall === OPEN || death.atCall === TRUNK;
      expect(records.asked.map((record) => record.commit)).toEqual(
        recordedAgain ? [world.trunk, world.trunk] : [world.trunk],
      );
      expect(world.candidates.offered).toEqual(offeredAgain ? [world.trunk, world.trunk] : [world.trunk]);
      // Where the record is seen is told again by that process too, and the log holds it once.
      const said = (await historyOf(survivor, stream)).map((event) => event.body);
      expect(said.filter((body) => body.type === "ChangeRecorded")).toStrictEqual([
        { type: "ChangeRecorded", record: FakeRecords.placeOf(stream) },
      ]);
      expect(said.filter((body) => body.type === "StreamMerged")).toHaveLength(1);
    },
  );
});

describe("a project file that asks for pull requests", () => {
  it("names the repository of GitHub that holds them", () => {
    expect(recorded.pullRequests).toEqual({ repository: "acme/shop" });
    expect(ProjectConfigSchema.parse(TEST_PROJECT).pullRequests).toBeUndefined();
  });

  it("says what is missing when it names no program that hands over the secret", () => {
    const bare = { ...TEST_PROJECT, remote: { url: remote.url }, pullRequests: { repository: "acme/shop" } };
    expect(ProjectConfigSchema.safeParse(bare).error?.issues).toEqual([
      {
        code: "custom",
        path: ["pullRequests"],
        message:
          "A project that records its changes in pull requests names the program that hands over its secret, in remote.credentials.",
      },
    ]);
  });

  it.each([
    ["no remote at all", { pullRequests: { repository: "acme/shop" } }],
    ["a repository that is no repository of GitHub", { remote, pullRequests: { repository: "shop" } }],
    [
      "a repository whose name is longer than GitHub gives one",
      { remote, pullRequests: { repository: `acme/${"s".repeat(136)}` } },
    ],
    ["no repository", { remote, pullRequests: {} }],
    ["a key it does not know", { remote, pullRequests: { repository: "acme/shop", draft: true } }],
  ])("is refused with %s", (_what, more) => {
    expect(ProjectConfigSchema.safeParse({ ...TEST_PROJECT, ...more }).success).toBe(false);
  });

  it("takes the longest name that GitHub gives a repository", () => {
    const longest = `acme/${"s".repeat(135)}`;
    const named = { ...TEST_PROJECT, remote, pullRequests: { repository: longest } };
    expect(ProjectConfigSchema.parse(named).pullRequests).toEqual({ repository: longest });
  });
});

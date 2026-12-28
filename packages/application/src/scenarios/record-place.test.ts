import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ChangeRecords } from "../merge/change-record.ts";
import type { RecordedCommand, WorkStore } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { streamOf } from "../service/front.ts";
import { placesOf } from "../service/label.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { FakeRecords } from "../testing/records.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const recorded = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  pullRequests: { repository: "acme/shop" },
});

/** One try for each step: a stream that the trunk refuses once is parked there. */
const ONE_TRY = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

const ABOUT = "the record of the stream stream-1 at the forge";
const PLACE = { address: "https://forge.test/records/stream-1" };
const PULL = { address: "https://github.com/acme/shop/pull/7", number: 7 };
const ANOTHER = { address: "https://github.com/acme/shop/pull/9", number: 9 };

/** Works on one request of a project, with a forge that records as a test says. */
async function delivered(project = recorded, records: ChangeRecords = new FakeRecords()) {
  const troubles = new RecordedTroubles();
  const app = testApplication({ project, records, troubles });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return { app, troubles };
}

/** Where the log of a stream says that the record of its change is seen, each time it says so. */
async function recordedIn(app: TestApplication, id = stream) {
  const history = await historyOf(app, id);
  return history.filter((event) => event.body.type === "ChangeRecorded");
}

/** What a stream is read as, as far as its places go. */
async function placesIn(app: TestApplication, project = recorded, id = stream) {
  const reading = await streamOf(app, project, id);
  if (!reading) throw new Error(`The stream ${id} is not found.`);
  return placesOf(reading);
}

describe("where the record of a change is seen", () => {
  it("is told to the stream by boros itself right after the record is opened, before the trunk takes the change", async () => {
    const { app } = await delivered();

    const history = await historyOf(app, stream);
    expect(history.slice(-2).map((event) => event.body)).toStrictEqual([
      { type: "ChangeRecorded", record: PLACE },
      { type: "StreamMerged", commit: app.world.trunk },
    ]);
    expect(history.at(-2)?.meta).toMatchObject({
      organization: recorded.organization,
      project: recorded.id,
      actor: { kind: "system" },
    });
    expect(await statusOf(app, stream)).toStrictEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
      record: PLACE,
    });
  });

  it("is in the reading of the stream, with the number that the forge gave it", async () => {
    const records = new FakeRecords();
    records.placeOf = () => PULL;
    const { app } = await delivered(recorded, records);

    expect((await recordedIn(app)).map((event) => event.body)).toStrictEqual([
      { type: "ChangeRecorded", record: PULL },
    ]);
    expect(await placesIn(app)).toStrictEqual({ record: PULL });
  });

  it("is nowhere for a stream of a project that asks for no record: its reading names no place", async () => {
    const { app } = await delivered(TEST_PROJECT);

    expect(await statusOf(app, stream)).toStrictEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(await recordedIn(app)).toEqual([]);
    expect(await placesIn(app, TEST_PROJECT)).toStrictEqual({});
  });

  it("is not in the log when the forge refused the record: nothing is recorded that is not there", async () => {
    const records = new FakeRecords();
    records.onOpen = () => {
      throw new Error("GitHub answered 403 to POST /repos/acme/shop/pulls");
    };
    const { app } = await delivered(recorded, records);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await recordedIn(app)).toEqual([]);
    expect(await placesIn(app)).toStrictEqual({});
  });

  // What a forge answers is text that boros reads: nothing holds it to the shape that the port names.
  it.each([
    ["an address that is none of the web", '{ "address": "memory://records/stream-1" }'],
    ["a number that is none", '{ "address": "https://github.com/acme/shop/pull/7", "number": 0 }'],
    ["no address", "{}"],
  ])(
    "is not kept when the forge names %s: the change enters, and the trouble is told",
    async (_what, answer) => {
      const records: ChangeRecords = { open: async () => JSON.parse(answer), close: async () => {} };
      const { app, troubles } = await delivered(recorded, records);

      expect(await statusOf(app, stream)).toStrictEqual({
        status: "merged",
        commit: app.world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      expect(await recordedIn(app)).toEqual([]);
      expect(troubles.told).toEqual([
        {
          about: ABOUT,
          wrong: [
            "The record of the change of the stream stream-1 is open at the forge, and where it is seen is not kept: the forge named a place that is no address of the web.",
          ],
        },
      ]);
    },
  );

  it("is recorded once when the record is asked for twice, as when the trunk left the stream behind", async () => {
    const records = new FakeRecords();
    const app = testApplication({ project: recorded, records });
    const other = StreamIdSchema.parse("stream-2");
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await runUntilIdle(app);

    expect(records.asked.filter((record) => record.stream === other)).toHaveLength(2);
    expect((await recordedIn(app, other)).map((event) => event.body)).toStrictEqual([
      { type: "ChangeRecorded", record: FakeRecords.placeOf(other) },
    ]);
    expect(await placesIn(app, recorded, other)).toStrictEqual({ record: FakeRecords.placeOf(other) });
  });

  it("is recorded again when the forge opened another record, and the reading names the last one", async () => {
    const records = new FakeRecords();
    const other = StreamIdSchema.parse("stream-2");
    let asked = 0;
    records.placeOf = (id) => (id === other && asked++ > 0 ? ANOTHER : PULL);
    const app = testApplication({ project: recorded, records });
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await runUntilIdle(app);

    expect((await recordedIn(app, other)).map((event) => event.body)).toStrictEqual([
      { type: "ChangeRecorded", record: PULL },
      { type: "ChangeRecorded", record: ANOTHER },
    ]);
    expect(await placesIn(app, recorded, other)).toStrictEqual({ record: ANOTHER });
  });

  it("stays in the reading of a stream that is parked, and is not recorded again when the stream is taken up and its record opened again", async () => {
    const records = new FakeRecords();
    const app = testApplication({ project: recorded, policy: ONE_TRY, records });
    app.world.onIntegrate = () => ({ kind: "conflict" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", record: PLACE });
    expect(await placesIn(app)).toStrictEqual({ record: PLACE });

    app.world.onIntegrate = () => undefined;
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);

    expect(records.asked).toHaveLength(2);
    expect(await statusOf(app, stream)).toStrictEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
      record: PLACE,
    });
    expect(await recordedIn(app)).toHaveLength(1);
  });

  it("is told as a command of boros that is no report, each time the record is asked for, and taken", async () => {
    const store = new MemoryStore();
    const commands: RecordedCommand[] = [];
    const watched: WorkStore = {
      close: () => {},
      transaction: (work) =>
        store.transaction((tx) =>
          work({
            ...tx,
            recordCommand: (command) => {
              commands.push(command);
              return tx.recordCommand(command);
            },
          }),
        ),
    };
    const app = testApplication({ store: watched, project: recorded, policy: ONE_TRY });
    app.world.onIntegrate = () => ({ kind: "conflict" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    app.world.onIntegrate = () => undefined;
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);

    const told = commands.filter((command) => command.type === "RecordChange");
    expect(told.map(({ stream: id, disposition, meta }) => ({ id, disposition, by: meta.actor }))).toEqual([
      { id: stream, disposition: "accepted", by: { kind: "system" } },
      { id: stream, disposition: "accepted", by: { kind: "system" } },
    ]);
  });
});

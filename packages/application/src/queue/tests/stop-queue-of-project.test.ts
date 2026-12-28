import { MS_PER_MINUTE, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_FIRST_LINES_OF_GATE_CHARS } from "../../gates/gate-runner.ts";
import { dispatch } from "../../service/dispatch.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { kindsInLogOf } from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import type { FakeGate } from "../../testing/gate-rounds.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { REHEARSED } from "../../testing/rehearsals.ts";
import { oneStep, plan, statusOf, stream, until } from "../../testing/requests.ts";
import {
  ABORTED,
  abortGatesOf,
  BLOG,
  endStopOfQueue,
  holdRoundsOfStreams,
  leaveRunAskedByDeadProcess,
  ofBlog,
  planInBlog,
  readStopsOf,
  readWhatIsKeptOf,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const THREE_PLACES = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 3 });
const PASSED: FakeGate = { kind: "passed" };
const HOW_IT_ENDED = "ended by a signal, with exit code 134";
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const games = StreamIdSchema.parse("games");
const pens = StreamIdSchema.parse("pens");
const ALL = [books, maps, games, pens];

function shopWithOnePlace(project = TEST_PROJECT, store = new MemoryStore()) {
  const clock = handClock();
  return { app: testApplication({ clock, policy: ONE_PLACE, project, store }), clock };
}

async function planAndWork(app: TestApplication, streams: readonly StreamId[]): Promise<void> {
  for (const id of streams) await plan(app, id, oneStep);
  await runUntilIdle(app);
}

async function listStatuses(app: TestApplication, streams: readonly StreamId[]): Promise<string[]> {
  return Promise.all(streams.map(async (id) => (await statusOf(app, id)).status));
}

describe.each([
  { of: "a gate", project: TEST_PROJECT, gate: "tests", sessions: 2 },
  { of: "a setup", project: REHEARSED, gate: "install", sessions: 0 },
])("the second stream in a row that one cause of $of keeps from running", ({ project, gate, sessions }) => {
  it("stops the starting of sessions, leaves the others ready with their logs as they were, and a passing rehearsal lets all of them reach the trunk", async () => {
    const { app, clock } = shopWithOnePlace(project);
    app.world.onGate = ({ name }) => (name === gate ? ABORTED : PASSED);
    for (const id of ALL) await plan(app, id, oneStep);
    const waiting = await readWhatIsKeptOf(app, [games, pens]);
    const stop = {
      organization: "acme",
      project: "shop",
      gate,
      firstLines: `${HOW_IT_ENDED}\nAborted`,
      streams: [books, maps],
      since: clock.now(),
      ownerToldAt: clock.now(),
    };

    for (const process of [app, { ...app }]) {
      await runUntilIdle(process);
      expect(await listStatuses(app, ALL)).toEqual(["parked", "parked", "ready", "ready"]);
      expect(await readWhatIsKeptOf(app, [games, pens])).toEqual(waiting);
      expect(app.world.requests).toHaveLength(sessions);
      expect(app.world.rounds).toHaveLength(2);
      expect(await readStopsOf(app)).toEqual([{ ...stop, id: expect.any(String) }]);
    }

    app.world.onGate = () => PASSED;
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(await listStatuses(app, ALL)).toEqual(ALL.map(() => "merged"));
    expect(await readStopsOf(app)).toMatchObject([{ ...stop, ended: { resumed: [books, maps] } }]);
  });
});

describe("a queue that no shared cause stops", () => {
  const killed = { ...ABORTED, exitCode: 137 };
  it.each<{ differ: string; onGate: (gate: string, id: StreamId) => FakeGate }>([
    {
      differ: "by command",
      onGate: (gate, id) => (gate === (id === books || id === games ? "lint" : "tests") ? ABORTED : PASSED),
    },
    { differ: "by first lines", onGate: (_gate, id) => (id === books || id === games ? ABORTED : killed) },
  ])("goes on when each failure is not that of the stream before, $differ", async ({ onGate }) => {
    const { app } = shopWithOnePlace(REHEARSED);
    app.world.onGate = ({ name }, _seen, { workspace, ref }) =>
      ref.id.endsWith("-setup") ? PASSED : onGate(name, workspace.stream);
    await planAndWork(app, ALL);
    expect(await listStatuses(app, ALL)).toEqual(ALL.map(() => "parked"));
    expect(app.world.requests).toHaveLength(ALL.length);
    expect(await readStopsOf(app)).toEqual([]);
  });

  it("goes on when one stream fails again and again", async () => {
    const { app, clock } = shopWithOnePlace();
    abortGatesOf(app, (id) => id === books);
    await planAndWork(app, [books]);
    for (let revisit = 0; revisit < 2; revisit++) {
      clock.advance(PACE_MS);
      await runUntilIdle(app);
    }
    const kinds = await kindsInLogOf(app, books);
    expect(kinds.filter((kind) => kind === "GatesCouldNotRun")).toHaveLength(3);
    await planAndWork(app, [maps]);
    expect(await listStatuses(app, [books, maps])).toEqual(["parked", "merged"]);
    expect(await readStopsOf(app)).toEqual([]);
  });

  it("goes on when the two failures are of two projects, and the stop of one project holds nothing of the other", async () => {
    const { app: alone, clock } = shopWithOnePlace();
    const app = withBlogBesideShop(alone);
    abortGatesOf(app, () => true);
    await planAndWork(app, [books]);
    await planInBlog(app);
    await runUntilIdle(app);
    expect(await listStatuses(app, [books, ofBlog])).toEqual(["parked", "parked"]);
    expect([await readStopsOf(app), await readStopsOf(app, BLOG)]).toEqual([[], []]);

    await planAndWork(app, [maps]);
    expect(await readStopsOf(app)).toMatchObject([{ project: "shop", streams: [books, maps] }]);
    expect(await readStopsOf(app, BLOG)).toEqual([]);
    abortGatesOf(app, (id) => id !== ofBlog);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(await listStatuses(app, [books, maps, ofBlog])).toEqual(["parked", "parked", "merged"]);
  });

  it("goes on when a command of the setup could not run among the gates, and ran before a run in between", async () => {
    const { app } = shopWithOnePlace(REHEARSED);
    app.world.onGate = ({ name }, _seen, { ref }) =>
      name === "install" && !ref.id.endsWith("-setup") ? ABORTED : PASSED;
    await planAndWork(app, [books, maps, games]);
    expect(await listStatuses(app, [books, maps, games])).toEqual(["parked", "parked", "parked"]);
    expect(await kindsInLogOf(app, maps)).toContain("RunSucceeded");
    expect(await readStopsOf(app)).toEqual([]);
  });
});

describe("a stream whose round of gates was under way when the queue stopped", () => {
  it("may still be parked by the cause, makes no other stop, and is taken up with the others", async () => {
    const clock = handClock();
    const app = testApplication({ clock, policy: THREE_PLACES });
    const { rounds, abortRoundOf } = holdRoundsOfStreams(app);
    for (const id of [books, maps, games]) await plan(app, id, oneStep);
    const working = runUntilIdle(app);
    await until(() => rounds.size === 3);
    abortRoundOf(books);
    abortRoundOf(maps);
    await until(async () => (await readStopsOf(app)).length === 1);
    expect(await listStatuses(app, [books, maps, games])).toEqual(["parked", "parked", "verifying"]);

    abortRoundOf(games);
    await working;
    expect((await statusOf(app, games)).status).toBe("parked");
    expect(await readStopsOf(app)).toMatchObject([{ streams: [books, maps] }]);

    app.world.onGates = () => ({ kind: "passed" });
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(await readStopsOf(app)).toMatchObject([{ ended: { resumed: [books, maps, games] } }]);
    expect(await listStatuses(app, [books, maps, games])).toEqual(["merged", "merged", "merged"]);
  });
});

describe("a session or a round of gates that a pass was about to start", () => {
  it("is not carried out when the queue stopped after it was read, and is once the stop is over", async () => {
    const app = testApplication({});
    await leaveRunAskedByDeadProcess(app);
    const kept = await readWhatIsKeptOf(app, [stream]);
    const [pending] = kept.pending;
    if (!pending) throw new Error("No run was asked.");
    await stopQueue(app);
    await dispatch(app, pending);
    expect(app.world.log).toEqual([]);
    expect(await readWhatIsKeptOf(app, [stream])).toEqual(kept);

    await endStopOfQueue(app);
    await dispatch(app, pending);
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);
  });
});

describe("what a stop of the queue keeps of the first lines", () => {
  const FILLER = "Q7mZ2rK9vB4nW8".repeat(3);
  const NPM_TOKEN = `npm_${FILLER.slice(0, 36)}`;
  const GITHUB_TOKEN = `ghp_${FILLER.slice(0, 36)}`;
  const AWS_KEY_ID = `AKIA${"QMZ2RK7WVBNH".repeat(2).slice(0, 16)}`;

  async function readFirstLinesKept(app: TestApplication, printed: string): Promise<string | undefined> {
    app.world.onGate = () => ({ ...ABORTED, printed });
    await planAndWork(app, [books, maps]);
    const [stop] = await readStopsOf(app);
    return stop?.firstLines;
  }

  it("keeps no line that holds a key, and still takes up the streams that printed it", async () => {
    const { app, clock } = shopWithOnePlace();
    const printed = `Reading the settings\nwith ${NPM_TOKEN} and ${GITHUB_TOKEN}\nAborted`;
    expect(await readFirstLinesKept(app, printed)).toBe(
      `${HOW_IT_ENDED}\nReading the settings\n[a key: GitHub token] [a key: npm token]\nAborted`,
    );
    abortGatesOf(app, () => false);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(await readStopsOf(app)).toMatchObject([{ ended: { resumed: [books, maps] } }]);
  });

  it("ends with the last line that says something, as what is kept of any gate", async () => {
    const { app } = shopWithOnePlace();
    expect(await readFirstLinesKept(app, "Aborted\r\n\r\n")).toBe(`${HOW_IT_ENDED}\nAborted`);
  });

  it("is as long as what is kept of any gate may be, also when what stands for a key is longer than the key", async () => {
    const { app } = shopWithOnePlace();
    const long = "z".repeat(MAX_FIRST_LINES_OF_GATE_CHARS - 105);
    const kept = await readFirstLinesKept(app, `${AWS_KEY_ID}\n${AWS_KEY_ID}\n${AWS_KEY_ID}\n${long}`);
    const mark = "[a key: AWS access key id]";
    expect(kept).toHaveLength(MAX_FIRST_LINES_OF_GATE_CHARS);
    expect(kept?.replaceAll("z", "")).toBe(`${HOW_IT_ENDED}\n${mark}\n${mark}\n${mark}\n`);
  });
});

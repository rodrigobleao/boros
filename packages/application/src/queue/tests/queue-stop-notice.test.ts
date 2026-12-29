import {
  EventMetaSchema,
  ID_MAX_CHARS,
  MAX_GATE_DETAIL_CHARS,
  MAX_GATE_NAME_CHARS,
  MAX_SUMMARY_CHARS,
  NO_USAGE,
  PolicySchema,
  StreamEventSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import type { FakeEnding } from "../../testing/endings.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { QUEUE_STOP_NOTICE } from "../../testing/notices.ts";
import { REHEARSED } from "../../testing/rehearsals.ts";
import { oneStep, open, plan } from "../../testing/requests.ts";
import { ABORTED, abortGatesOf } from "../../testing/stopped-queues.ts";
import { QueueStopSchema } from "../queue-stop.ts";
import {
  type QueueStopNotice,
  QueueStopNoticeSchema,
  type StreamOfQueueStop,
  writeNoticeOfQueueStop,
} from "../queue-stop-notice.ts";

const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const FILLER = "Q7mZ2rK9vB4nW8".repeat(3);
const NPM_TOKEN = `npm_${FILLER.slice(0, 36)}`;
const AWS_KEY_ID = `AKIA${"QMZ2RK7WVBNH".repeat(2).slice(0, 16)}`;
const MARK_OF_AWS_KEY_ID = "[a key: AWS access key id]";

async function readOnlyNotice(app: TestApplication): Promise<QueueStopNotice> {
  await runUntilIdle(app);
  const [notice, ...more] = app.world.noticesOfQueueStops;
  if (!notice) throw new Error("No notice of a stopped queue was sent.");
  expect(more).toEqual([]);
  return notice;
}

async function readLastRunsBeforeSetupBroke(ending: FakeEnding): Promise<StreamOfQueueStop["lastRun"][]> {
  const app = testApplication({ policy: ONE_PLACE, project: REHEARSED });
  let isBroken = false;
  app.world.onGate = ({ name }) => (isBroken && name === "install" ? ABORTED : { kind: "passed" });
  app.world.onRun = () => {
    isBroken = true;
    return ending;
  };
  await plan(app, books, oneStep);
  await open(app, maps);
  const { gate, streams } = await readOnlyNotice(app);
  expect([gate, ...streams.map(({ stream }) => stream)]).toEqual(["install", books, maps]);
  return streams.map(({ lastRun }) => lastRun);
}

describe("what the notice of a stopped queue says that the last run of each stream answered", () => {
  it.each<{ how: string; ending: FakeEnding; answer: string }>([
    {
      how: "the summary of a run that succeeded",
      ending: { kind: "succeeded", summary: "The model of a book is in place." },
      answer: "The model of a book is in place.",
    },
    {
      how: "the reason of a run that failed",
      ending: { kind: "failed", why: "The model has no key." },
      answer: "The model has no key.",
    },
  ])(
    "is $how, and for the other that no run had started, though it was planned and its setup was tried",
    async ({ ending, answer }) => {
      expect(await readLastRunsBeforeSetupBroke(ending)).toEqual([
        { kind: "answered", answer },
        { kind: "none_started" },
      ]);
    },
  );
});

describe("the last event in which a run ended", () => {
  const RAN = { step: 0, attempt: 1, usage: NO_USAGE };
  const ROUTE = { runtime: "claude" };
  const EARLIER = { type: "RunFailed", ...RAN, why: "An earlier run." };
  const SETUP_ABORTED = { type: "SetupCouldNotRun", step: 0, attempt: 2, gate: "install", detail: "Aborted" };

  async function readLastRunOf(bodies: readonly object[]): Promise<StreamOfQueueStop["lastRun"]> {
    const history = bodies.map((body, index) => ({
      meta: EventMetaSchema.parse({
        id: `event-${index}`,
        organization: "acme",
        project: "shop",
        stream: books,
        sequence: index + 1,
        occurredAt: 1,
        causedBy: "command-1",
        actor: { kind: "system", id: "boros" },
      }),
      body: StreamEventSchema.parse(body),
    }));
    const stop = QueueStopSchema.parse({
      id: "stop-1",
      organization: "acme",
      project: "shop",
      gate: "install",
      firstLines: "Aborted",
      streams: [books, maps],
      since: 1,
    });
    const tx = { eventsOf: (stream: StreamId) => (stream === books ? history : []) };
    const { streams } = await writeNoticeOfQueueStop(tx, stop);
    expect(streams[1]).toEqual({ stream: maps, lastRun: { kind: "none_started" } });
    return streams[0].lastRun;
  }

  it.each([
    { type: "RunSucceeded", ...RAN, summary: "These words." },
    { type: "RunFailed", ...RAN, why: "These words." },
    { type: "RunWithoutTurn", ...RAN, why: "These words." },
    { type: "RunOutOfReach", ...RAN, why: "These words." },
    { type: "RunPastLimit", ...RAN, why: "These words.", timeWentTo: "model" },
    { type: "RunBlockedOutside", ...RAN, why: "These words." },
    { type: "RunPostponed", ...RAN, runtime: "claude", until: 9, why: "These words." },
    { type: "RequestCalledInvalid", work: "run", ...RAN, why: "These words." },
  ])("gives its words when it is $type, whatever was tried after it", async (ended) => {
    const started = { type: "RunStarted", step: 0, attempt: 2, route: ROUTE };
    expect(await readLastRunOf([EARLIER, ended, started, SETUP_ABORTED])).toEqual({
      kind: "answered",
      answer: "These words.",
    });
  });

  it.each([
    { type: "PlanningFailed", why: "The planner said nothing.", usage: NO_USAGE },
    { type: "RequestCalledInvalid", work: "planning", why: "No text.", usage: NO_USAGE },
  ])("is none for a planning that gave no plan, which is no run: $type", async (failed) => {
    expect(await readLastRunOf([failed, SETUP_ABORTED])).toEqual({ kind: "none_started" });
  });
});

describe("a key in what the notice of a stopped queue quotes", () => {
  async function readNoticeOfRunsSaying(summary: string, printed: string): Promise<QueueStopNotice> {
    const app = testApplication({ policy: ONE_PLACE });
    app.world.onRun = () => ({ kind: "succeeded", summary });
    abortGatesOf(app, () => true);
    app.world.onGate = () => ({ ...ABORTED, printed });
    for (const id of [books, maps]) await plan(app, id, oneStep);
    return readOnlyNotice(app);
  }

  it("is taken out with its whole line, which a mark that names its kind replaces, in the first lines and in the answers", async () => {
    const notice = await readNoticeOfRunsSaying(
      `The shop reads its key.\nIt is ${NPM_TOKEN} for now.\nDone.`,
      `Reading\nwith ${NPM_TOKEN}\nAborted`,
    );
    expect(notice.firstLines).toBe(
      "ended by a signal, with exit code 134\nReading\n[a key: npm token]\nAborted",
    );
    const answer = "The shop reads its key.\n[a key: npm token]\nDone.";
    expect(notice.streams.map(({ lastRun }) => lastRun)).toEqual([
      { kind: "answered", answer },
      { kind: "answered", answer },
    ]);
    expect(JSON.stringify(notice)).not.toContain(NPM_TOKEN);
  });

  it("leaves an answer within its limit, also when the mark is longer than the key", async () => {
    const summary = `${AWS_KEY_ID}\n${"z".repeat(MAX_SUMMARY_CHARS - AWS_KEY_ID.length - 1)}`;
    const { streams } = await readNoticeOfRunsSaying(summary, "Aborted");
    const [{ lastRun }] = streams;
    const cut = " [cut]";
    const room = MAX_SUMMARY_CHARS - MARK_OF_AWS_KEY_ID.length - 1 - cut.length;
    expect(lastRun).toEqual({ kind: "answered", answer: `${MARK_OF_AWS_KEY_ID}\n${"z".repeat(room)}${cut}` });
  });
});

describe("the limits of the notice of a stopped queue", () => {
  const isRead = (fields: object) =>
    QueueStopNoticeSchema.safeParse({ ...QUEUE_STOP_NOTICE, ...fields }).success;
  const [first, second] = QUEUE_STOP_NOTICE.streams;
  const answering = (chars: number) => ({
    streams: [first, { ...second, lastRun: { kind: "answered", answer: "x".repeat(chars) } }],
  });

  it("hold every text up to its own, and none past it", () => {
    expect(isRead({ id: "s".repeat(ID_MAX_CHARS) })).toBe(true);
    expect(isRead({ id: "s".repeat(ID_MAX_CHARS + 1) })).toBe(false);
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS) })).toBe(true);
    expect(isRead({ gate: "g".repeat(MAX_GATE_NAME_CHARS + 1) })).toBe(false);
    expect(isRead({ firstLines: "x".repeat(MAX_GATE_DETAIL_CHARS) })).toBe(true);
    expect(isRead({ firstLines: "x".repeat(MAX_GATE_DETAIL_CHARS + 1) })).toBe(false);
    expect(isRead(answering(MAX_SUMMARY_CHARS))).toBe(true);
    expect(isRead(answering(MAX_SUMMARY_CHARS + 1))).toBe(false);
  });

  it("leave out none of what it says, and let it be of no other kind", () => {
    const fields = ["kind", "id", "organization", "project", "since", "gate", "firstLines", "streams"];
    for (const field of fields) expect([field, isRead({ [field]: undefined })]).toEqual([field, false]);
    expect(isRead({ kind: "merged" })).toBe(false);
    expect(isRead({ streams: [first] })).toBe(false);
    expect(isRead({ streams: [first, { lastRun: second.lastRun }] })).toBe(false);
    expect(isRead({ streams: [first, { ...second, lastRun: { kind: "answered" } }] })).toBe(false);
    expect(isRead({ streams: [first, { ...second, lastRun: { kind: "lost" } }] })).toBe(false);
  });
});

import { runUntilIdle, streamOf, tellStream } from "@boros/application";
import {
  handClock,
  oneStep,
  openOwn,
  plan,
  stream,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  tell,
  testApplication,
  until,
} from "@boros/application/testing";
import {
  ActorIdSchema,
  EffectIdSchema,
  InstantSchema,
  PolicySchema,
  StreamIdSchema,
  type StreamState,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { openApiOf } from "../openapi.ts";
import { ROUTES } from "../routes.ts";
import { StreamViewSchema, viewOf } from "../views.ts";

const strongest = { runtime: "fake", model: "the-strongest" };
const oneAttempt = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
const diagnosed = PolicySchema.parse({
  ...oneAttempt,
  routes: { ...TEST_POLICY.routes, diagnose: strongest },
});

/** The view of a stream whose only attempt gave up, while whoever is asked next is out of quota. */
async function viewUnder(policy: typeof oneAttempt) {
  const clock = handClock();
  const app = testApplication({ policy, clock });
  const until = InstantSchema.parse(clock.now() + 60_000);
  const postponed = { kind: "postponed", until, why: "Out of quota." } as const;
  app.world.onRun = () => ({ kind: "failed", why: "It does not build." });
  app.world.onDiagnose = () => postponed;
  app.world.onReplan = () => postponed;
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const reading = await streamOf(app, TEST_PROJECT, stream);
  if (!reading) throw new Error("The stream was not found.");
  return { view: viewOf(reading), until };
}

describe("the view of a stream whose step keeps failing", () => {
  it("says that it waits to hear why, at which step, and for which runtime", async () => {
    const { view, until } = await viewUnder(diagnosed);
    expect(StreamViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({
      status: "diagnosing",
      step: 1,
      steps: 1,
      attempt: 1,
      waitingFor: { runtime: "fake", until, why: "Out of quota." },
      sessions: 2,
    });
  });

  it("says that it waits for a new plan of what is left, and for which runtime", async () => {
    const { view, until } = await viewUnder(oneAttempt);
    expect(StreamViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({
      status: "replanning",
      step: 1,
      steps: 1,
      waitingFor: { runtime: "fake", until, why: "Out of quota." },
      sessions: 2,
    });
  });
});

describe("the view of a stream whose request named no tier to let its change into the trunk by itself", () => {
  it("has no key for it, not even one left empty, whether a person asked or boros did", async () => {
    const app = testApplication({});
    const own = StreamIdSchema.parse("own");
    await plan(app, stream, oneStep);
    await openOwn(app, own, ["Two steps failed at their first run."]);
    for (const id of [stream, own]) {
      const reading = await streamOf(app, TEST_PROJECT, id);
      if (!reading) throw new Error("The stream was not found.");
      const keys = Object.keys(viewOf(reading));
      expect(keys).toContain("status");
      expect(keys).not.toContain("autonomy");
    }
  });

  it("shows the tier that a log names only when a person asked: boros's own work is held to its policy whatever it names", async () => {
    const app = testApplication({});
    const own = StreamIdSchema.parse("own");
    await plan(app, stream, oneStep);
    await openOwn(app, own, ["Two steps failed at their first run."]);
    const naming = async (id: typeof stream) => {
      const reading = await streamOf(app, TEST_PROJECT, id);
      if (!reading) throw new Error("The stream was not found.");
      const [first, ...rest] = reading.history;
      const body = first?.body;
      if (!first || (body?.type !== "StreamOpened" && body?.type !== "StreamPlanned")) {
        throw new Error("The stream was not opened.");
      }
      return viewOf({
        ...reading,
        history: [{ ...first, body: { ...body, autonomy: "T3" } }, ...rest],
      });
    };
    expect(await naming(stream)).toHaveProperty("autonomy", "T3");
    const keys = Object.keys(await naming(own));
    expect(keys).toContain("askedBy");
    expect(keys).not.toContain("autonomy");
  });
});

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const ana = { kind: "person", id: "ana" };

async function cardOf(app: TestApplication) {
  const reading = await streamOf(app, TEST_PROJECT, stream);
  if (!reading) throw new Error("The stream was not found.");
  return viewOf(reading);
}

/** A stream whose run works until it is stopped, cancelled while it works, and what the card says while it stops. */
async function cancelledAtWork() {
  const app = testApplication({});
  app.world.onRun = () => new Promise(() => {});
  await plan(app, stream, oneStep);
  const working = runUntilIdle(app);
  await until(() => app.world.requests.length === 1);
  await tell(app, stream, cancel);
  const stopping = await cardOf(app);
  await working;
  return { app, stopping };
}

describe("the card of a cancelled stream", () => {
  it("says who cancelled a stream that was not at work", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, cancel);
    const card = await cardOf(app);
    expect(StreamViewSchema.parse(card)).toEqual(card);
    expect(card).toMatchObject({ status: "parked", reason: "cancelled", cancelledBy: ana });
  });

  it("says who cancelled a stream at work, while it stops and once it is parked, and not boros, which parked it", async () => {
    const { app, stopping } = await cancelledAtWork();
    expect(stopping).toMatchObject({ status: "stopping", cancelledBy: ana });
    const parked = await cardOf(app);
    expect(parked).toMatchObject({ status: "parked", reason: "cancelled", cancelledBy: ana });
  });

  it("names the stop, not boros, when the parking comes right after it", async () => {
    const { app } = await cancelledAtWork();
    const reading = await streamOf(app, TEST_PROJECT, stream);
    if (!reading) throw new Error("The stream was not found.");
    const history = reading.history.filter((event) => event.body.type !== "WorkStopped");
    expect(history.at(-2)?.body.type).toBe("StreamStopping");
    expect(viewOf({ ...reading, history })).toMatchObject({ status: "parked", cancelledBy: ana });
  });

  it("names the stop, not boros, when processes left by the stopped work were ended before the parking and after it", async () => {
    const { app } = await cancelledAtWork();
    const reading = await streamOf(app, TEST_PROJECT, stream);
    const last = reading?.history.at(-1);
    if (!reading || !last) throw new Error("The stream was not found.");
    const effect = EffectIdSchema.parse("effect-1");
    const processesEnded = {
      ...last,
      body: { type: "ProcessesEnded", work: "run", effect, count: 2 } as const,
    };
    expect(last).toMatchObject({ meta: { actor: { kind: "system" } }, body: { type: "StreamParked" } });
    const history = [...reading.history.slice(0, -1), processesEnded, last, processesEnded];
    expect(viewOf({ ...reading, history })).toMatchObject({ status: "parked", cancelledBy: ana });
  });

  it("names whoever gave the order, not boros, when boros recorded something else after it", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, cancel);
    const reading = await streamOf(app, TEST_PROJECT, stream);
    const last = reading?.history.at(-1);
    if (!reading || !last) throw new Error("The stream was not found.");
    const record = { address: "https://forge.test/records/stream-1" };
    const recorded = {
      ...last,
      meta: { ...last.meta, actor: { kind: "system" } as const },
      body: { type: "ChangeRecorded", record } as const,
    };
    const history = [...reading.history, recorded];
    expect(viewOf({ ...reading, history })).toMatchObject({ status: "parked", cancelledBy: ana });
  });

  it("names nobody, and has no key for it, when the log it is read from holds no order to stop", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, cancel);
    const reading = await streamOf(app, TEST_PROJECT, stream);
    if (!reading) throw new Error("The stream was not found.");
    const card = viewOf({ ...reading, history: reading.history.slice(0, 1) });
    expect(card).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(Object.keys(card)).not.toContain("cancelledBy");
  });

  it("names the service whose token cancelled it", async () => {
    const app = testApplication({});
    const ci = { kind: "service", id: ActorIdSchema.parse("ci") } as const;
    await plan(app, stream, oneStep);
    await tellStream(app, { project: TEST_PROJECT, actor: ci }, stream, cancel);
    expect(await cardOf(app)).toMatchObject({ status: "parked", reason: "cancelled", cancelledBy: ci });
  });

  it("names nobody once the stream was taken up again, whether it then reached the trunk or parked for another reason", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, cancel);
    await tell(app, stream, { type: "ResumeStream" });
    const resumed = await cardOf(app);
    expect(resumed.status).toBe("ready");
    expect(Object.keys(resumed)).not.toContain("cancelledBy");
    await runUntilIdle(app);
    const merged = await cardOf(app);
    expect(merged.status).toBe("merged");
    expect(Object.keys(merged)).not.toContain("cancelledBy");

    const held = testApplication({});
    held.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(held, stream, oneStep);
    await tell(held, stream, cancel);
    await tell(held, stream, { type: "ResumeStream" });
    await runUntilIdle(held);
    const parked = await cardOf(held);
    expect(parked).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(Object.keys(parked)).not.toContain("cancelledBy");
  });
});

type StatusOfWork = Exclude<StreamState["status"], "absent" | "inconsistent">;

const EVERY_STATUS_OF_WORK: Readonly<Record<StatusOfWork, true>> = {
  queued: true,
  planning: true,
  ready: true,
  running: true,
  verifying: true,
  diagnosing: true,
  replanning: true,
  analyzing: true,
  sealing: true,
  checking: true,
  assessing: true,
  reviewing: true,
  integrating: true,
  reverifying: true,
  proving: true,
  stopping: true,
  merged: true,
  divided: true,
  parked: true,
};

describe("the document of the API", () => {
  it("names every status that the work of a stream can be in", () => {
    const statuses = Object.keys(EVERY_STATUS_OF_WORK).join(", ");
    expect(StreamViewSchema.shape.status.description).toContain(`Where the stream is: ${statuses}.`);
  });

  it("tells a client that a divided stream is known by its parts, since it has neither commit nor reason", () => {
    const { description } = StreamViewSchema.shape.status;
    expect(description).toContain(
      "Once it is divided it is over, which is no failure: the steps of its plan go on, in order, in other streams, each with one step or more, and it has neither `commit` nor `reason`, but `parts`, the names of those streams.",
    );
    expect(description).toContain("tells the end of a stream by `commit`, `reason` or `parts`.");
  });

  it("describes the report with the ladder that a failing step climbs, rung by rung", () => {
    const document = JSON.stringify(openApiOf(ROUTES, "0.5.0-test"));
    for (const name of ["ladder", "attempts", "rescue", "contenders", "replan", "reached", "solved"]) {
      expect(document).toContain(`"${name}"`);
    }
    expect(document).not.toContain('"rescuedAndMerged"');
    expect(document).toContain('"cancelledBy"');
  });
});

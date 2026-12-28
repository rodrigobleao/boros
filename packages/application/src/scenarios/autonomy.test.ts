import { ActorIdSchema, CommandIdSchema, PolicySchema, StreamIdSchema, type Tier } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { autonomyNamed, openedAs } from "../log/history.ts";
import { type Asker, askForWork, recordRequest, WorkRequestSchema } from "../service/front.ts";
import type { WaitingRequest } from "../service/inbox.ts";
import { takeIn } from "../service/inbox.ts";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../testing/inbox.ts";
import { FORECAST_OF_TEST_POLICY } from "../testing/projects.ts";
import { historyOf, oneStep, statusOf } from "../testing/requests.ts";

const ana: Asker = { project: TEST_PROJECT, actor: { kind: "person", id: ActorIdSchema.parse("ana") } };
const id = (name: string) => StreamIdSchema.parse(name);
const books = id("books");
const maps = id("maps");

const SECRET = { paths: [".env.production"], lines: 1 };
const CODE = { paths: ["src/model.ts"], lines: 10 };

const reviewer = { runtime: "other-family", model: "reader" };
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: reviewer },
});

/** A request that brings its steps, and says up to which tier its change enters the trunk by itself when one is given. */
const request = (stream: string, autonomy?: Tier) =>
  WorkRequestSchema.parse({ intent: "Sell books.", stream, steps: oneStep, autonomy });

/** An application in which every stream changes the same files. */
function changing(change: typeof SECRET, policy = withReviewer) {
  const app = testApplication({ policy, clock: handClock(5_000) });
  app.world.onChange = () => change;
  return app;
}

describe("a request that says up to which tier its change enters the trunk by itself", () => {
  it("is refused when it names a tier that there is not, and names none when it says nothing", () => {
    expect(WorkRequestSchema.safeParse({ intent: "Sell books.", autonomy: "T4" }).success).toBe(false);
    expect(WorkRequestSchema.safeParse({ intent: "Sell books.", autonomy: "T0" }).success).toBe(true);
    expect(WorkRequestSchema.parse({ intent: "Sell books." })).toStrictEqual({ intent: "Sell books." });
  });

  it("reaches the trunk with the change that parks the same request when it names none", async () => {
    const app = changing(SECRET);
    await askForWork(app, ana, request("books"));
    await askForWork(app, ana, request("maps", "T3"));
    await runUntilIdle(app);

    expect(await statusOf(app, books)).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      detail:
        "The change is T3, above the T2 that this request lets into the trunk by itself. .env.production is T3. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
    });
    expect(await statusOf(app, maps)).toMatchObject({ status: "merged" });
    // The tier named lets the change in, and spares it nothing else: it was read like the other.
    expect(app.world.log.filter((line) => line.startsWith("review"))).toEqual([
      "review books round 1",
      "review maps round 1",
    ]);
  });

  it("is held to the tier it names also when that is lower than the tier of the policy", async () => {
    const app = changing(CODE);
    await askForWork(app, ana, request("books", "T0"));
    await askForWork(app, ana, request("maps"));
    await runUntilIdle(app);

    expect(await statusOf(app, books)).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      detail:
        "The change is T1, above the T0 that this request lets into the trunk by itself. src/model.ts is T1. Ask again with `autonomy` T1 to let it in, or let this one in with `boros authorize`.",
    });
    expect(await statusOf(app, maps)).toMatchObject({ status: "merged" });
  });

  it("says so in the event that opens its stream, with its steps or planned by boros, and is held to it through the planning", async () => {
    const app = changing(SECRET);
    await askForWork(app, ana, request("books", "T3"));
    await askForWork(
      app,
      ana,
      WorkRequestSchema.parse({ intent: "Sell maps.", stream: "maps", autonomy: "T3" }),
    );
    await askForWork(app, ana, WorkRequestSchema.parse({ intent: "Sell pens.", stream: "pens" }));

    const brought = await historyOf(app, books);
    expect(brought[0]?.body).toStrictEqual({
      type: "StreamPlanned",
      intent: "Sell books.",
      plan: oneStep,
      autonomy: "T3",
      forecast: FORECAST_OF_TEST_POLICY,
    });
    const asked = await historyOf(app, maps);
    expect(asked[0]?.body).toStrictEqual({ type: "StreamOpened", intent: "Sell maps.", autonomy: "T3" });
    expect(autonomyNamed(brought)).toBe("T3");
    expect(openedAs(asked)).toStrictEqual({ own: false, autonomy: "T3" });
    expect((await historyOf(app, id("pens")))[0]?.body).toStrictEqual({
      type: "StreamOpened",
      intent: "Sell pens.",
    });
    expect(openedAs(await historyOf(app, id("pens")))).toStrictEqual({ own: false, autonomy: undefined });
    expect(autonomyNamed([])).toBeUndefined();

    await runUntilIdle(app);
    expect(await statusOf(app, maps)).toMatchObject({ status: "merged" });
    expect(await statusOf(app, id("pens"))).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
    });
  });
});

describe("a stream whose change ended above what its request lets into the trunk", () => {
  it("is over: it holds no place, nothing is pending for it, boros never takes it up, and its end is told once", async () => {
    const one = PolicySchema.parse({ ...withReviewer, maxConcurrentStreams: 1 });
    const clock = handClock(5_000);
    const app = testApplication({ policy: one, clock });
    app.world.onChange = (stream) => (stream === "books" ? SECRET : CODE);
    await askForWork(app, ana, request("books"));
    await runUntilIdle(app);
    expect(await statusOf(app, books)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(app.world.notices).toMatchObject([
      { stream: "books", ending: "parked", reason: "needs_authorization" },
    ]);

    // The one place that the policy gives is free: the next request works and reaches the trunk.
    await askForWork(app, ana, request("maps"));
    await runUntilIdle(app);
    expect(await statusOf(app, maps)).toMatchObject({ status: "merged" });
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);

    expect(await nextWake(app)).toBeUndefined();
    clock.advance(365 * 86_400_000);
    await runUntilIdle(app);
    expect((await historyOf(app, books)).at(-1)?.body.type).toBe("StreamParked");
    expect(app.world.notices.filter((notice) => notice.stream === "books")).toHaveLength(1);
  });
});

describe("a request that boros makes for itself", () => {
  const system = { project: TEST_PROJECT, actor: { kind: "system" } } as const;

  it("names no tier, whatever it brought: the event that opens its stream says none, with steps or without", async () => {
    const app = changing(SECRET);
    const evidence = ["gate: tests refused work 2 times in 1 stream"];
    await app.store.transaction(async (tx) => {
      const asked = { intent: "Fix the gate.", evidence, autonomy: "T3" } as const;
      await recordRequest(app, tx, system, CommandIdSchema.parse("own-1"), { ...asked, stream: books });
      const brought = { ...asked, steps: oneStep, stream: maps };
      await recordRequest(app, tx, system, CommandIdSchema.parse("own-2"), brought);
      await recordRequest(app, tx, ana, CommandIdSchema.parse("asked"), { ...asked, stream: id("pens") });
    });

    expect((await historyOf(app, books))[0]?.body).toStrictEqual({
      type: "StreamOpened",
      intent: "Fix the gate.",
      evidence,
    });
    expect((await historyOf(app, maps))[0]?.body).toStrictEqual({
      type: "StreamPlanned",
      intent: "Fix the gate.",
      plan: oneStep,
      forecast: FORECAST_OF_TEST_POLICY,
    });
    // The same request, asked by a person, names the tier.
    expect((await historyOf(app, id("pens")))[0]?.body).toMatchObject({ autonomy: "T3" });

    await runUntilIdle(app);
    expect(await statusOf(app, books)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(await statusOf(app, maps)).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(await statusOf(app, id("pens"))).toMatchObject({ status: "merged" });
  });
});

describe("a request that waits in the inbox of a project and names a tier in the way of its place", () => {
  /** What the inbox was asked to say of each request it was told was taken. */
  function told(inbox: FakeInbox): WaitingRequest[] {
    const said: WaitingRequest[] = [];
    inbox.onAcknowledge = (request) => {
      said.push(request);
    };
    return said;
  }

  it("opens a stream that says the tier, is told what its stream holds, and reaches the trunk where the same request without it parks", async () => {
    const inbox = new FakeInbox();
    const named = { ...waitingRequest(1, "Add the settings"), autonomy: "T3" } as const;
    const plain = waitingRequest(2, "Add the settings");
    inbox.ask(TEST_PROJECT, named, plain);
    const app = testApplication({ inbox, policy: withReviewer });
    app.world.onChange = () => SECRET;
    const said = told(inbox);

    expect(await takeIn(app, TEST_PROJECT)).toEqual({ opened: [named.stream, plain.stream], problems: [] });
    expect((await historyOf(app, named.stream))[0]?.body).toStrictEqual({
      type: "StreamOpened",
      intent: "Add the settings",
      autonomy: "T3",
    });
    expect((await historyOf(app, plain.stream))[0]?.body).toStrictEqual({
      type: "StreamOpened",
      intent: "Add the settings",
    });
    expect(said).toStrictEqual([named, { ...plain, autonomy: undefined }]);

    await runUntilIdle(app);
    expect(await statusOf(app, named.stream)).toMatchObject({ status: "merged" });
    expect(await statusOf(app, plain.stream)).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
    });
  });

  it("is told what its stream holds and not what the place says later: a tier named after it was taken changes nothing", async () => {
    const inbox = new FakeInbox();
    const first = waitingRequest(1, "Add the settings");
    inbox.ask(TEST_PROJECT, first);
    const app = testApplication({ inbox, policy: withReviewer });
    app.world.onChange = () => SECRET;
    // The first time, saying that the request was taken fails: it is said at the next reading.
    inbox.onAcknowledge = () => {
      throw new Error("The place does not answer.");
    };
    expect((await takeIn(app, TEST_PROJECT)).problems).toHaveLength(1);

    const later = new FakeInbox();
    later.ask(TEST_PROJECT, { ...first, autonomy: "T3" });
    const said = told(later);
    expect(await takeIn({ ...app, inbox: later }, TEST_PROJECT)).toEqual({ opened: [], problems: [] });
    expect(said).toStrictEqual([{ ...first, autonomy: undefined }]);

    await runUntilIdle(app);
    expect(await statusOf(app, first.stream)).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
    });
  });
});

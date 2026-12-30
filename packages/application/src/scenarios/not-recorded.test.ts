import {
  EffectSchema,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  OwnRequestSchema,
  type StreamCommand,
  StreamEventSchema,
  StreamIdSchema,
  TARGET_OWN_REQUEST_CHARS,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand, NotRecorded } from "../log/handle-command.ts";
import { saidBy } from "../log/troubles.ts";
import type { StoredEvent, WorkStore, WorkTransaction } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_LOCAL_ROUND,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
} from "../testing/calls.ts";
import { handClock, sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { openOwn } from "../testing/own.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { fromOwner, historyOf, oneStep, open, plan, statusOf, stream } from "../testing/requests.ts";
import { zodSays } from "../testing/zod-says.ts";

const other = StreamIdSchema.parse("stream-2");

/** Everything the store holds that a command could have added to. */
function heldBy(app: TestApplication) {
  return app.store.transaction(async (tx) => ({
    events: [...(await tx.eventsOf(stream)), ...(await tx.eventsOf(other))],
    effects: await tx.pendingEffects(),
    open: await tx.openStreams(),
  }));
}

/**
 * Takes a command to the stream in a transaction that goes on after the command failed, as one that
 * tells several streams would. Answers what the command failed with. What the transaction wrote
 * before the failure is kept, so a command that had written anything would show.
 */
function failureOf(
  app: TestApplication,
  id: string,
  command: StreamCommand,
  through: (tx: WorkTransaction) => WorkTransaction = (tx) => tx,
): Promise<unknown> {
  return app.store.transaction(async (tx) => {
    try {
      return await handleCommand(app, through(tx), fromOwner(id), stream, command);
    } catch (failure) {
      return failure;
    }
  });
}

/** The same log, with the title of its first step one character longer than a title may be now. */
function withLongTitle(history: readonly StoredEvent[]): StoredEvent[] {
  return history.map((event) => {
    if (event.body.type !== "StreamPlanned") return event;
    const plan = event.body.plan.map((step) => ({ ...step, title: "T".repeat(MAX_TITLE_CHARS + 1) }));
    return { ...event, body: { ...event.body, plan } };
  });
}

describe("an event or an effect that could not be read again", () => {
  it("is not written, and nothing of its command is: the error names the stream, the event and the field", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    const before = await heldBy(app);
    const why = "x".repeat(MAX_SUMMARY_CHARS + 1);

    const failure = await failureOf(app, "cancel-1", { type: "CancelStream", why });

    expect(failure).toBeInstanceOf(NotRecorded);
    const parked = { type: "StreamParked", reason: "cancelled", detail: why };
    expect(saidBy(failure)).toBe(
      `The stream stream-1 cannot record the event StreamParked: detail: ${zodSays(StreamEventSchema, parked, "detail")}`,
    );
    expect(await heldBy(app)).toEqual(before);
    const known = await app.store.transaction((tx) => tx.hasCommand(fromOwner("cancel-1").id));
    expect(known).toBe(false);
  });

  it("is refused as an effect too, when the events are read and what they ask for is not", async () => {
    // A log of a time when a title held more: its events are read from the store as they are, and
    // the run that the next one asks for would carry that title.
    const app = testApplication({});
    await plan(app, stream, oneStep);
    const before = await heldBy(app);
    const old = withLongTitle(await historyOf(app, stream));

    const failure = await failureOf(app, "start-1", { type: "StartWork" }, (tx) => ({
      ...tx,
      eventsOf: () => old,
    }));

    expect(failure).toBeInstanceOf(NotRecorded);
    const run = { kind: "ExecuteRun", title: "T".repeat(MAX_TITLE_CHARS + 1) };
    expect(saidBy(failure)).toBe(
      `The stream stream-1 cannot ask for the effect ExecuteRun: title: ${zodSays(EffectSchema, run, "title")}`,
    );
    expect(await heldBy(app)).toEqual(before);
  });

  it("is not in the way of a command that says as much as its fields hold", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    const why = "x".repeat(MAX_SUMMARY_CHARS);

    expect(await failureOf(app, "cancel-1", { type: "CancelStream", why })).toMatchObject({
      kind: "accepted",
    });
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", detail: why });
  });
});

describe("a request that boros makes of itself", () => {
  const asLongAsItMayBe = "x".repeat(8_000);

  it("is refused when boros asks it of itself in one character more than it may", async () => {
    const app = testApplication({});
    const longer = `${asLongAsItMayBe}x`;
    const failure = await openOwn(app, stream, ["a fact"], longer).catch((thrown: unknown) => thrown);

    expect(failure).toBeInstanceOf(NotRecorded);
    expect(saidBy(failure)).toBe(
      `The stream stream-1 cannot record what boros asks of itself: intent: ${zodSays(OwnRequestSchema, longer)}`,
    );
    expect(await heldBy(app)).toEqual({ events: [], effects: [], open: [] });
    expect((await openOwn(app, stream, ["a fact"], asLongAsItMayBe)).kind).toBe("accepted");
  });

  it("is taken whole when boros asks it of itself in more than it aims at", async () => {
    const app = testApplication({});
    const intent = "x".repeat(TARGET_OWN_REQUEST_CHARS + 1);
    expect((await openOwn(app, stream, ["a fact"], intent)).kind).toBe("accepted");
    expect((await historyOf(app, stream))[0]?.body).toMatchObject({ type: "StreamOpened", intent });
  });

  it("is held to that length alone: a person may ask in more, and boros plans what they asked", async () => {
    const app = testApplication({});
    await open(app, stream, `${asLongAsItMayBe}x`);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

/** The name of a check as an adapter that cuts nothing would hand it in: longer than any gate name. */
const LONG_NAME = "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16) / ".padEnd(200, "x");

const NOT_HELD = `The stream stream-1 cannot record the event GatesAskedAgain: gate: ${zodSays(StreamEventSchema, { type: "GatesAskedAgain", gate: LONG_NAME }, "gate")}`;

/** A world whose gates refuse the work of the first stream under a name that no event holds, and pass the other. */
function worldOfALongName(): FakeWorld {
  const world = new FakeWorld();
  world.onGates = (request) =>
    request.workspace.stream === stream
      ? { kind: "failed", gate: LONG_NAME, detail: "1 failed" }
      : { kind: "passed" };
  return world;
}

async function ask(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await plan(app, other, oneStep);
}

describe("an answer of an adapter that the log of a stream cannot hold", () => {
  it("fails the effect like any other failure: the stream is parked and says what was refused, and the others go on", async () => {
    const clock = handClock();
    const app = testApplication({ world: worldOfALongName(), clock });
    await ask(app);

    await runPastPauses(app, clock);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: NOT_HELD,
    });
    expect((await statusOf(app, other)).status).toBe("merged");
    // Three tries with their pauses, as for an adapter that fails: nothing of the first two was recorded.
    expect(app.world.rounds.filter((round) => round.workspace.stream === stream)).toHaveLength(3);
    const { events } = await heldBy(app);
    for (const { body } of events) expect(StreamEventSchema.safeParse(body).success).toBe(true);
    expect(events.map(({ body }) => body.type)).not.toContain("GatesAskedAgain");
  });

  it("is told from a store that failed, which stops the work and counts against no effect", async () => {
    const store = new MemoryStore();
    const full: WorkStore = {
      transaction: (work) =>
        store.transaction((tx) =>
          work({
            ...tx,
            completeEffect: () => {
              throw new Error("The disk is full.");
            },
          }),
        ),
      close: () => {},
    };
    const app = testApplication({ store: full });
    // A run that is asked for again starts again, so each time its effect is carried out shows.
    app.world.remembers = false;
    await plan(app, stream, oneStep);

    await expect(runUntilIdle(app)).rejects.toThrow("The disk is full.");

    expect(app.world.requests).toHaveLength(1);
  });
});

const ROUNDS_THAT_NEVER_REPORT = 3;
const CALLS_UNTIL_GIVEN_UP = CALLS_OF_A_RUN + ROUNDS_THAT_NEVER_REPORT * CALLS_OF_A_LOCAL_ROUND + 1;
const CALLS = CALLS_UNTIL_GIVEN_UP + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

describe("the process dying at any call, while an adapter hands in what the log cannot hold", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const clock = handClock();
    const calls = await callsIn(testApplication({ world: worldOfALongName(), clock }), async (app) => {
      await ask(app);
      await runPastPauses(app, clock);
    });
    expect(calls).toBe(CALLS);
  });

  it.each(everyDeath(CALLS))(
    "at call $atCall, $moment it took effect: a new process parks the stream for it, and writes nothing unreadable",
    async (death) => {
      const store = new MemoryStore();
      const world = worldOfALongName();
      const clock = handClock();
      const dying = mortal(testApplication({ store, world, clock, ids: sequentialIds("first") }), death);
      await ask(dying.app);
      await Promise.race([runPastPauses(dying.app, clock), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, clock, ids: sequentialIds("second") });
      await runPastPauses(survivor, clock);

      expect(await statusOf(survivor, stream)).toMatchObject({ reason: "effect_failed", detail: NOT_HELD });
      expect((await statusOf(survivor, other)).status).toBe("merged");
      for (const { body } of store.allEvents()) expect(StreamEventSchema.safeParse(body).success).toBe(true);
    },
  );
});

import {
  ActorSchema,
  CommandIdSchema,
  EventIdSchema,
  InstantSchema,
  MS_PER_DAY,
  PolicySchema,
  SequenceSchema,
  StreamEventSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { evidenceOf, MAX_EVIDENCE_CHARS } from "./evidence.ts";
import { streamsOf } from "./front.ts";
import type { StoredEvent } from "./ports.ts";
import { runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "./testing/fakes.ts";
import { openOwn } from "./testing/own.ts";
import { oneStep, open, plan, tell, twoSteps } from "./testing/requests.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const at = (ms: number) => InstantSchema.parse(ms);
const DAY_30 = 30 * MS_PER_DAY;
const HEADING = "What boros measured in the work of the project shop in the last 7 days, one fact a line:";
const NO_WORK = [
  "numbers: 0 streams, 0 in the trunk, 0 under way",
  "numbers: 0 steps committed, 0 at their first run",
  "numbers: 0 changes read, 0 approved at the first reading",
];

const policy = PolicySchema.parse({
  ...TEST_POLICY,
  routes: {
    ...TEST_POLICY.routes,
    review: { runtime: "other-family", model: "reader" },
    rescue: { runtime: "fake", model: "strongest" },
  },
});

const finding = (path: string, problem: string) => ({ path, problem, evidence: "The test of it fails." });

async function measured(app: TestApplication) {
  const histories = (await streamsOf(app, TEST_PROJECT)).map((reading) => reading.history);
  return evidenceOf(TEST_PROJECT.id, histories, app.clock.now());
}

/** A week of work in which something of every kind went wrong. */
async function aWeek() {
  const clock = handClock(DAY_30 + 5_000);
  const app = testApplication({ policy, clock });
  const { world } = app;
  const rounds = new Map<string, number>();
  world.onGates = ({ workspace }) => {
    const round = (rounds.get(workspace.stream) ?? 0) + 1;
    rounds.set(workspace.stream, round);
    if (workspace.stream.startsWith("broken")) return { kind: "failed", gate: "tests", detail: "1 failed" };
    if (workspace.stream === "flaky" && round === 1) return { kind: "failed", gate: "lint", detail: "late" };
    return { kind: "passed" };
  };
  world.onRun = () => {
    clock.advance(90_000);
    return { kind: "succeeded", summary: "done" };
  };
  world.onChange = (stream) =>
    stream === "held"
      ? { paths: [".env.production"], lines: 1 }
      : { paths: stream === "books" ? ["package.json"] : ["src/model.ts"], lines: 12 };
  world.onReview = (request) =>
    request.workspace.stream === "books" && request.attempt === 1
      ? {
          verdict: "reject",
          findings: [
            finding("src/price.ts", "The price is rounded\nbefore the discount."),
            finding("src/price.ts", "A negative price is taken."),
            finding("src/cart.ts", "The cart forgets the last item."),
          ],
        }
      : { verdict: "approve", findings: [] };
  world.onPlan = () => ({
    steps: [{ title: "Add the model", instructions: "Write it." }],
    assumptions: ["One author per book.", "Prices are in cents."],
  });
  await plan(app, id("broken-z"), oneStep);
  await plan(app, id("broken-a"), oneStep);
  await plan(app, id("flaky"), oneStep);
  await plan(app, id("held"), oneStep);
  await plan(app, id("good"), twoSteps);
  await open(app, id("books"));
  await runUntilIdle(app);
  return { app, clock };
}

describe("what boros measured in the work of a project", () => {
  it("is one fact a line: what went wrong sorted, then what boros asked for itself, then the numbers", async () => {
    const { app } = await aWeek();
    await openOwn(app, id("improve-lint"), ["flaky: lint refused work and passed when asked again, 1 times"]);
    await openOwn(app, id("improve-tests"), ["gate: tests refused work 6 times, in broken-a, broken-z"]);
    await tell(app, id("improve-tests"), { type: "CancelStream" });
    const evidence = await measured(app);

    const facts = [
      "again: a run of books after review_rejected was repeated 1 times",
      "again: a run of broken-a after gate_failed was repeated 2 times",
      "again: a run of broken-z after gate_failed was repeated 2 times",
      "assumed: books: One author per book.",
      "assumed: books: Prices are in cents.",
      "flaky: lint refused work and passed when asked again, 1 times",
      "gate: tests refused work 6 times, in broken-a, broken-z",
      "parked: broken-a, attempts_exhausted. The gate tests failed.",
      "parked: broken-z, attempts_exhausted. The gate tests failed.",
      "parked: held, needs_authorization. The change is T3, above the T2 that enters the trunk without authorization. .env.production is T3.",
      "parked: improve-tests, cancelled. The stream was cancelled.",
      "rescue: broken-a was handed to the rescue",
      "rescue: broken-z was handed to the rescue",
      "review: 1 findings in src/cart.ts, in books. The first: The cart forgets the last item.",
      "review: 2 findings in src/price.ts, in books. The first: The price is rounded before the discount.",
      "own: boros asked for improve-lint by itself, and it is queued",
      "own: boros asked for improve-tests by itself, and it is parked, cancelled",
      "numbers: 8 streams, 3 in the trunk, 1 under way",
      "numbers: a stream took 2 sessions and 17 minutes to the trunk, at the median",
      "numbers: 5 steps committed, 4 at their first run",
      "numbers: 2 changes read, 1 approved at the first reading",
    ];
    expect(evidence.facts).toEqual(facts);
    expect(evidence.text).toBe([HEADING, ...facts.map((fact) => `- ${fact}`)].join("\n"));
    expect(evidence.signals).toBe(15);
  });

  it("is the same text whenever it is read on one day, and loses what is older than seven whole days", async () => {
    const { app, clock } = await aWeek();
    const first = await measured(app);
    clock.advance(60_000);
    expect(await measured(app)).toEqual(first);

    // The window starts with the day, seven days back: the work of day 30 is read all through day 37.
    clock.advance(7 * MS_PER_DAY);
    expect((await measured(app)).signals).toBe(first.signals);
    clock.advance(MS_PER_DAY);
    expect(await measured(app)).toEqual({
      facts: [first.facts[9], ...NO_WORK],
      signals: 1,
      text: expect.stringContaining(HEADING),
    });
  });

  it("tells nothing that went wrong when the work went well or there was none, and still counts it", async () => {
    expect(evidenceOf(TEST_PROJECT.id, [[]], at(1_000))).toEqual({
      facts: NO_WORK,
      signals: 0,
      text: [HEADING, ...NO_WORK.map((fact) => `- ${fact}`)].join("\n"),
    });

    const app = testApplication({ clock: handClock(1_000) });
    await plan(app, id("good"), oneStep);
    await runUntilIdle(app);
    expect(await measured(app)).toMatchObject({
      signals: 0,
      facts: [
        "numbers: 1 streams, 1 in the trunk, 0 under way",
        "numbers: a stream took 1 sessions and 0 minutes to the trunk, at the median",
        "numbers: 1 steps committed, 1 at their first run",
        "numbers: 0 changes read, 0 approved at the first reading",
      ],
    });
  });
});

/** An event of a stream as the store keeps it, made by hand for what depends on its instant or its size. */
function stored(
  stream: string,
  sequence: number,
  occurredAt: number,
  body: unknown,
  system = false,
): StoredEvent {
  return {
    meta: {
      id: EventIdSchema.parse(`event-${stream}-${sequence}`),
      organization: TEST_PROJECT.organization,
      project: TEST_PROJECT.id,
      actor: ActorSchema.parse(system ? { kind: "system" } : { kind: "person", id: "ana" }),
      stream: id(stream),
      sequence: SequenceSchema.parse(sequence),
      causedBy: CommandIdSchema.parse(`command-${stream}`),
      occurredAt: at(occurredAt),
    },
    body: StreamEventSchema.parse(body),
  };
}

const steps = [{ title: "Add the model", instructions: "Write it." }];

/** A stream that someone asked for, whose planner took these things for granted at an instant. */
function assuming(stream: string, plannedAt: number, assumptions: string[]): StoredEvent[] {
  return [
    stored(stream, 1, 0, { type: "StreamOpened", intent: "Sell books" }),
    stored(stream, 2, plannedAt, { type: "StreamPlanned", intent: "Sell books", plan: steps, assumptions }),
  ];
}

describe("the edges of what boros measured", () => {
  const now = at(DAY_30 + 5_000);
  const since = DAY_30 - 7 * MS_PER_DAY;

  it("reads an event from the first instant of its window, and none from the instant before", () => {
    const refused = (when: number) => [
      stored("books", 1, 0, { type: "StreamOpened", intent: "Sell books" }),
      stored("books", 2, when, { type: "GatesFailed", purpose: "step", gate: "tests", detail: "no" }),
    ];
    const told = "gate: tests refused work 1 times, in books";
    expect(evidenceOf(TEST_PROJECT.id, [refused(since)], now).facts).toContain(told);
    expect(evidenceOf(TEST_PROJECT.id, [refused(since - 1)], now).facts).not.toContain(told);
  });

  it("names a stream that boros opened for itself from the first instant of its window, and no other", () => {
    const own = (when: number, system: boolean) => [
      stored("improve-lint", 1, when, { type: "StreamOpened", intent: "Fix it." }, system),
    ];
    const told = "own: boros asked for improve-lint by itself, and it is queued";
    expect(evidenceOf(TEST_PROJECT.id, [own(since, true)], now).facts).toContain(told);
    expect(evidenceOf(TEST_PROJECT.id, [own(since - 1, true)], now).facts).not.toContain(told);
    expect(evidenceOf(TEST_PROJECT.id, [own(since, false)], now).facts).not.toContain(told);
  });

  it("cuts a fact that is longer than a line of it may be, with a mark, and keeps it on one line", () => {
    const { facts } = evidenceOf(
      TEST_PROJECT.id,
      [assuming("books", since, [`a\n b ${"x".repeat(400)}`])],
      now,
    );
    expect(facts[0]).toHaveLength(300);
    expect(facts[0]?.startsWith("assumed: books: a b xxx")).toBe(true);
    expect(facts[0]?.endsWith("xxx [cut]")).toBe(true);
  });

  /** Twenty facts of which the last has the length given, and the numbers after them. */
  const many = (last: number) => {
    const long = (count: number) => Array.from({ length: count }, () => "x".repeat(280));
    const streams = [assuming("a", since, long(10)), assuming("b", since, long(9))];
    return evidenceOf(TEST_PROJECT.id, [...streams, assuming("c", since, ["y".repeat(last)])], now);
  };

  it("holds as many characters as it may and not one more: what does not fit is left out, and counted", () => {
    const short = many(1);
    const room = MAX_EVIDENCE_CHARS - short.text.length;
    expect(short.facts).toHaveLength(23);
    expect(room).toBeGreaterThan(0);
    expect(room).toBeLessThan(285);

    const full = many(1 + room);
    expect(full.text).toHaveLength(MAX_EVIDENCE_CHARS);
    expect(full.facts).toHaveLength(23);
    expect(full.text.split("\n").at(-1)).toBe("- numbers: 0 changes read, 0 approved at the first reading");

    const over = many(2 + room);
    expect(over.facts).toEqual(
      full.facts.slice(0, 22).map((fact, index) => (index === 19 ? `${fact}y` : fact)),
    );
    expect(over.text.split("\n").at(-1)).toBe("(1 more facts did not fit)");
    expect(over.text).toBe(
      [HEADING, ...over.facts.map((fact) => `- ${fact}`), "(1 more facts did not fit)"].join("\n"),
    );
  });
});

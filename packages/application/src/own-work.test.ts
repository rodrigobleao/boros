import { InstantSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ownOpening } from "./history.ts";
import { runUntilIdle } from "./run.ts";
import { summaryOf, WorkSummarySchema } from "./summary.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { openOwn } from "./testing/own.ts";
import { id } from "./testing/proposing.ts";
import { historyOf, open, statusOf, tell } from "./testing/requests.ts";

const at = (ms: number) => InstantSchema.parse(ms);
const own = id("improve-tests");
const asked = id("books");

/** An owner who has nothing read, lets every tier in, and asks nothing of a change to what judges it. */
const lenient = PolicySchema.parse({
  ...TEST_POLICY,
  review: { fromTier: "T3" },
  risk: { autonomy: "T3", judges: { tier: "T0", testsTier: "T0" } },
});

/** One stream that boros opened for itself and one that its owner asked for, both changing the same files. */
async function both(paths: string[]) {
  const app = testApplication({ policy: lenient, clock: handClock(5_000) });
  app.world.onChange = () => ({ paths, lines: 12 });
  await openOwn(app, own, ["gate: tests refused work 2 times, in broken"]);
  await open(app, asked);
  await runUntilIdle(app);
  const reviewed = app.world.log.filter((line) => line.startsWith("review"));
  return { app, reviewed };
}

describe("a stream that boros opened for itself", () => {
  it("is told apart by who is behind its first event: the system, and nobody who asks", async () => {
    const { app } = await both(["src/model.ts"]);
    expect(ownOpening(await historyOf(app, own))?.body).toMatchObject({ type: "StreamOpened" });
    expect(ownOpening(await historyOf(app, asked))).toBeUndefined();
    expect(ownOpening([])).toBeUndefined();
  });

  it("is read before the trunk though it is ordinary code, where the same change asked by the owner is not", async () => {
    const { app, reviewed } = await both(["src/model.ts"]);
    expect(reviewed).toEqual(["review improve-tests round 1"]);
    expect((await statusOf(app, own)).status).toBe("merged");
    expect((await statusOf(app, asked)).status).toBe("merged");
  });

  it("ends parked, read, when it changes what judges it, where the same change asked by the owner goes in", async () => {
    const { app, reviewed } = await both(["src/model.ts", "package.json"]);
    expect(reviewed).toEqual(["review improve-tests round 1"]);
    expect((await statusOf(app, asked)).status).toBe("merged");
    expect(await statusOf(app, own)).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      detail:
        "The change is T3, above the T2 that this request lets into the trunk by itself. package.json decides how a change is judged. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
    });

    expect((await tell(app, own, { type: "AuthorizeStream" })).kind).toBe("accepted");
    await runUntilIdle(app);
    expect((await statusOf(app, own)).status).toBe("merged");
  });
});

describe("the summary of what boros asked for itself", () => {
  const window = [at(0), at(1_000_000)] as const;

  it("lists each stream that it opened inside the window, with what it rests on and where it is now", async () => {
    const clock = handClock(5_000);
    const app = testApplication({ clock });
    await openOwn(app, id("improve-old"), ["an old fact"]);
    clock.advance(10);
    await openOwn(app, id("improve-done"), ["gate: tests refused work 2 times, in broken"], "Fix the gate.");
    await runUntilIdle(app);
    clock.advance(10);
    await openOwn(app, id("improve-dropped"), ["a fact", "another fact"], "Drop it.");
    await tell(app, id("improve-dropped"), { type: "CancelStream" });
    clock.advance(10);
    await openOwn(app, id("improve-new"), ["a new fact"], "Do it.");
    await open(app, asked);
    const names = ["improve-new", "improve-dropped", "books", "improve-done", "improve-old"];
    const histories = await Promise.all(names.map((name) => historyOf(app, id(name))));

    expect(summaryOf(histories, at(5_010), at(1_000_000)).proposed).toStrictEqual([
      {
        stream: id("improve-done"),
        intent: "Fix the gate.",
        evidence: ["gate: tests refused work 2 times, in broken"],
        status: "merged",
        at: at(5_010),
      },
      {
        stream: id("improve-dropped"),
        intent: "Drop it.",
        evidence: ["a fact", "another fact"],
        status: "parked",
        reason: "cancelled",
        at: at(5_020),
      },
      {
        stream: id("improve-new"),
        intent: "Do it.",
        evidence: ["a new fact"],
        status: "queued",
        at: at(5_030),
      },
    ]);
    expect(summaryOf(histories, at(5_031), at(1_000_000)).proposed).toEqual([]);
  });

  it("is read back as it was made, field for field, by whatever takes a summary as JSON", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    await openOwn(app, id("improve-dropped"), ["a fact", "another fact"], "Drop it.");
    await tell(app, id("improve-dropped"), { type: "CancelStream" });
    const made = summaryOf([await historyOf(app, id("improve-dropped"))], ...window);
    const sent: unknown = JSON.parse(JSON.stringify(made));

    expect(made.proposed).toHaveLength(1);
    expect(Object.keys(made.proposed[0] ?? {}).sort()).toEqual([
      "at",
      "evidence",
      "intent",
      "reason",
      "status",
      "stream",
    ]);
    expect(WorkSummarySchema.parse(sent)).toStrictEqual(made);
  });

  it.each(["stream", "evidence", "status", "at"])(
    "is not read when a stream of it has no %s, and is read as none when a summary names none",
    (field) => {
      const proposal: Record<string, unknown> = {
        stream: "improve-a",
        evidence: ["a fact"],
        status: "queued",
        at: 5_000,
      };
      const { [field]: _left, ...without } = proposal;
      const empty = summaryOf([], ...window);
      const { proposed: _none, ...older } = empty;

      expect(WorkSummarySchema.safeParse({ ...empty, proposed: [proposal] }).success).toBe(true);
      expect(WorkSummarySchema.safeParse({ ...empty, proposed: [without] }).success).toBe(false);
      expect(WorkSummarySchema.parse(older)).toStrictEqual(empty);
    },
  );

  it("is empty for work that only others asked for", async () => {
    const app = testApplication({});
    await open(app, asked);
    expect(summaryOf([await historyOf(app, asked)], ...window).proposed).toEqual([]);
  });
});

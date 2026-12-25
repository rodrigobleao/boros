import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { NoticeSchema } from "./notice.ts";
import { runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { NO_REPLAN_POLICY, testApplication } from "./testing/fakes.ts";
import { runPastPauses } from "./testing/pauses.ts";
import { historyOf, oneStep, open, plan, statusOf, stream, tell } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";

describe("the end of a stream", () => {
  it("is told to the outside once, with what was asked, the commit and what the work consumed", async () => {
    const app = testApplication({});
    await open(app, stream, "Let readers search the catalogue by author.");
    await runUntilIdle(app);

    expect(app.world.notices).toHaveLength(1);
    expect(app.world.notices[0]).toMatchObject({
      organization: "acme",
      project: "shop",
      stream: "stream-1",
      openedBy: "open-stream-1",
      ending: "merged",
      intent: "Let readers search the catalogue by author.",
      commit: app.world.trunk,
      sessions: 2,
      usage: { costMicroUsd: 20_000 },
    });
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });

  it("says why, when the stream stopped without reaching the trunk", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "expected 2, got 3" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.notices).toMatchObject([
      {
        ending: "parked",
        reason: "attempts_exhausted",
        detail: "the work on one of its steps failed as many times as it may.",
        sessions: 2,
      },
    ]);
    expect(app.world.notices[0]).not.toHaveProperty("commit");
  });

  it("holds nothing of what a gate printed, in any field of what is sent", async () => {
    const key = ["ghp", "a1B2".repeat(9)].join("_");
    const printed = ["/home/ana/shop/src/pay.test.ts:12", `Unauthorized: ${key}`];
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: printed.join("\n") });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    expect(history.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({
        type: "GatesFailed",
        detail: "/home/ana/shop/src/pay.test.ts:12\nUnauthorized: [a key: GitHub token]",
      }),
    );
    expect(app.world.notices).toHaveLength(1);
    const sent = JSON.stringify(app.world.notices[0]);
    for (const part of [...printed, key, "ghp", "a1B2", "/home", "pay.test.ts", "Unauthorized"]) {
      expect(sent).not.toContain(part);
    }
  });

  const keyInLastWords = ["ghp", "Q7w".repeat(12)].join("_");
  const lastWords = `The registry refused me with ${keyInLastWords}.`;

  it.each([
    { how: "failed", ending: { kind: "failed", why: lastWords } },
    {
      how: "said that it is blocked",
      ending: { kind: "answered", answer: { status: "blocked", summary: lastWords } },
    },
  ] as const)("holds no key that was in the last words of a run that $how", async ({ ending }) => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onRun = () => ending;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(JSON.stringify(await historyOf(app, stream))).toContain(keyInLastWords);
    expect(app.world.notices).toMatchObject([
      { ending: "parked", detail: "the work on one of its steps failed as many times as it may." },
    ]);
    expect(JSON.stringify(app.world.notices)).not.toContain(keyInLastWords);
  });

  it("says why by the reason alone, and not in the words of whoever stopped the stream", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await tell(app, stream, { type: "CancelStream", why: "See /home/ana/notes.txt." });
    await runUntilIdle(app);

    expect(app.world.notices).toMatchObject([
      { reason: "cancelled", detail: "whoever answers for the work told the stream to stop." },
    ]);
  });

  it("names the reason that the stream is parked for, and its sentence, also when the trunk refused it for a clash", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onIntegrate = () => ({ kind: "conflict" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    expect(app.world.notices).toMatchObject([
      {
        ending: "parked",
        reason: "attempts_exhausted",
        detail: "the work on one of its steps failed as many times as it may.",
      },
    ]);
  });

  it("is told once for a stream that was parked and then cancelled, as it was when it stopped", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect(await tell(app, stream, { type: "CancelStream", why: "Dropped." })).toMatchObject({
      kind: "accepted",
    });
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(app.world.notices).toMatchObject([{ ending: "parked", reason: "effect_failed" }]);
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });

  it("is told again when the telling fails, under the same id, until it gets through: no trouble is told", async () => {
    const troubles = new RecordedTroubles();
    const clock = handClock();
    const app = testApplication({ troubles, clock });
    let attempts = 0;
    app.world.onNotice = () => {
      if (++attempts < 3) throw new Error("the receiver is down");
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(attempts).toBe(3);
    expect(app.world.notices).toHaveLength(1);
    expect(troubles.told).toEqual([]);
  });

  it("is given up after three tries, and changes nothing of the stream: the work is in the trunk", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    let attempts = 0;
    app.world.onNotice = () => {
      attempts += 1;
      throw new Error("the receiver is gone");
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(attempts).toBe(3);
    expect(app.world.notices).toEqual([]);
    expect(await statusOf(app, stream)).toEqual({
      status: "merged",
      commit: app.world.trunk,
      trunk: { kind: "asked", reading: 1 },
    });
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });

  it("is said as a trouble when it is given up, once: of that one notice, with the stream and the last reason", async () => {
    const troubles = new RecordedTroubles();
    const clock = handClock();
    const app = testApplication({ troubles, clock });
    const ids: string[] = [];
    app.world.onNotice = (notice) => {
      ids.push(notice.id);
      throw new Error(`the receiver is gone, try ${ids.length}`);
    };
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);

    expect(ids).toHaveLength(3);
    expect(troubles.told).toEqual([
      {
        about: `the effect ${ids[0]}`,
        wrong: [
          "The notice that the stream stream-1 is over was given up after 3 tries, spread over the pauses of the policy: the receiver is gone, try 3",
        ],
      },
    ]);
  });

  it("is a document that its schema reads back whole, with the command that opened the stream", async () => {
    const app = testApplication({});
    await open(app, stream, "Let readers search the catalogue by author.");
    await runUntilIdle(app);

    const [notice] = app.world.notices;
    const read = NoticeSchema.parse(JSON.parse(JSON.stringify(notice)));
    expect(read).toEqual(notice);
    expect(read.openedBy).toBe("open-stream-1");
  });

  it("names the command that opened the stream, whatever was told to the stream after it", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep, "the-request-of-ana");
    await tell(app, stream, { type: "CancelStream", why: "Not now." });
    await runUntilIdle(app);

    expect(app.world.notices).toMatchObject([
      { ending: "parked", reason: "cancelled", openedBy: "the-request-of-ana" },
    ]);
  });

  it("says of work that changed no file that it changed nothing, and of work that changed files nothing of it", async () => {
    const app = testApplication({});
    app.world.onChange = (changed) =>
      changed === "empty" ? { paths: [], lines: 0 } : { paths: ["src/search.ts"], lines: 4 };
    await plan(app, StreamIdSchema.parse("empty"), oneStep);
    await plan(app, StreamIdSchema.parse("full"), oneStep);
    await runUntilIdle(app);

    const empty = app.world.notices.find((notice) => notice.stream === "empty");
    const full = app.world.notices.find((notice) => notice.stream === "full");
    expect(empty).toMatchObject({ ending: "merged", changedNothing: true });
    expect(full).toMatchObject({ ending: "merged" });
    expect(full).not.toHaveProperty("changedNothing");
    expect(NoticeSchema.parse(JSON.parse(JSON.stringify(empty)))).toEqual(empty);
  });

  it("is not told while the stream is still at work", async () => {
    const app = testApplication({});
    app.world.onRun = () => ({ kind: "postponed", why: "out of quota" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.notices).toEqual([]);
  });
});

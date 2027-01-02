import { EffectIdSchema, EffectSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { mortal } from "../../testing/deaths.ts";
import { type FakeEnding, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream, tell, until } from "../../testing/requests.ts";
import { stopStrays } from "../work.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;

/** A run that goes on until something ends it: what an agent at work looks like from here. */
const atWork = () => new Promise<FakeEnding>(() => {});

const pendingOf = (app: ReturnType<typeof testApplication>) =>
  app.store.transaction((tx) => tx.pendingEffects());

describe("work that a boros that died left going", () => {
  it("is ended when boros starts, when the stream was told to stop by a boros that died before it stopped the work", async () => {
    const app = testApplication({});
    app.world.onRun = atWork;
    await plan(app, stream, oneStep);
    void runUntilIdle(app);
    await until(() => app.world.requests.length === 1);
    // The process dies right after it recorded the cancel: stopping the run is its first call outside, and it never makes it.
    const dying = mortal(app, { atCall: 1, moment: "before" });
    void tell(dying.app, stream, cancel);
    await dying.died;
    await until(async () => (await statusOf(app, stream)).status === "stopping");
    expect(app.world.stopped).toEqual([]);

    const next = testApplication({ store: app.store, world: app.world });
    expect(await next.world.list()).toHaveLength(1);
    await stopStrays(next);

    expect(next.world.stopped).toContainEqual({ kind: "run", ref: app.world.requests[0]?.run });
    await until(async () => (await statusOf(app, stream)).status === "parked");
    expect(await statusOf(app, stream)).toMatchObject({
      reason: "cancelled",
      at: { spentMicroUsd: app.world.usage.costMicroUsd },
    });
  });

  it("is ended when boros starts, when no stream waits for it at all", async () => {
    const app = testApplication({});
    const stray = {
      kind: "gates",
      ref: { stream, id: EffectIdSchema.parse("an-effect-that-is-gone") },
    } as const;
    app.world.left = [stray];
    expect(await stopStrays(app)).toBe(1);
    expect(app.world.stopped).toEqual([stray]);
    expect(await app.world.list()).toEqual([]);
  });

  it("is told apart from the work of a pending effect, which is left alone", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    const [run] = await pendingOf(app);
    if (!run) throw new Error("The run was not asked for.");
    const stray = { stream, id: EffectIdSchema.parse("an-effect-that-is-gone") };
    app.world.left = [
      { kind: "run", ref: { stream, id: run.id } },
      { kind: "gates", ref: { stream, id: EffectIdSchema.parse(`${run.id}-setup`) } },
      { kind: "gates", ref: stray },
    ];

    expect(await stopStrays(app)).toBe(1);
    expect(app.world.stopped).toEqual([{ kind: "gates", ref: stray }]);
  });

  it.each([
    { told: "they say that it is open", of: { mendOpen: true }, stopped: [] },
    { told: "they say nothing of it", of: {}, stopped: ["gates-wrong-changes"] },
  ])(
    "is told apart from the round that tries a short mend, which is awaited only beside gates that are told of one: $told",
    async ({ of, stopped }) => {
      const app = testApplication({});
      const { organization, id: project } = TEST_PROJECT;
      const gates: PendingEffect = {
        id: EffectIdSchema.parse("gates"),
        stream,
        origin: { organization, project },
        effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step", ...of }),
      };
      await app.store.transaction((tx) => tx.enqueue([gates]));
      app.world.left = ["gates", "gates-wrong-changes"].map((id) => ({
        kind: "gates",
        ref: { stream, id: EffectIdSchema.parse(id) },
      }));

      expect(await stopStrays(app)).toBe(stopped.length);
      expect(app.world.stopped.map(({ ref }) => ref.id)).toEqual(stopped);
    },
  );

  it("is told apart from a run of no stream, of a reading or of an interview, which is found again and not ended", async () => {
    const app = testApplication({});
    const workNamed = (id: string) =>
      ({ kind: "run", ref: { stream, id: EffectIdSchema.parse(id) } }) as const;
    const ofNoStream = [workNamed("propose-5-1"), workNamed("interview-orders-1")];
    const stray = workNamed("an-interview-orders-1");
    app.world.left = [...ofNoStream, stray];

    expect(await stopStrays(app)).toBe(1);
    expect(app.world.stopped).toEqual([stray]);
    expect(await app.world.list()).toEqual(ofNoStream);
  });
});

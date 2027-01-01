import {
  EffectIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ForgeSilence } from "../gates/remote-checks.ts";
import type { Awaitable, PendingEffect, WorkStore } from "../ports.ts";

const origin = {
  organization: OrganizationIdSchema.parse("acme"),
  project: ProjectIdSchema.parse("shop"),
};

/** An effect that waits for gates, of a stream of the project that the cases record in. */
export function effect(id: string, stream: string): PendingEffect {
  return {
    id: EffectIdSchema.parse(id),
    stream: StreamIdSchema.parse(stream),
    origin,
    effect: { kind: "RunGates", ask: 1, purpose: "step" },
  };
}

/** Two instants of a next try, the second after the first. */
const SOON = InstantSchema.parse(60_000);
const LATER = InstantSchema.parse(120_000);

const SILENCE: ForgeSilence = { since: SOON, firstFailure: "The read of the checks ran out of time." };
const LATER_SILENCE: ForgeSilence = { since: LATER, firstFailure: "The read of the checks was cut." };

/**
 * What the application relies on from the effects in any store of the work: they are handed out in
 * order until completed, their failures are counted, and a failed one keeps the instant of its next
 * try, across a restart. Part of `describeWorkStore`, with the same `open` and `again`.
 */
export function describeEffectsInStore(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the effects to carry out`, () => {
    it("hands out pending effects oldest first, and never one that was completed", async () => {
      const store = await open();
      const first = effect("effect-1", "stream-a");
      const second = effect("effect-2", "stream-b");
      await store.transaction((tx) => tx.enqueue([first, second]));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([first, second]);
      await store.transaction((tx) => tx.completeEffect(first.id));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([second]);
      await store.transaction((tx) => tx.completeEffect(second.id));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([]);
      await store.close();
    });

    it("counts the failures of an effect, one by one", async () => {
      const store = await open();
      const pending = effect("effect-1", "stream-a");
      await store.transaction((tx) => tx.enqueue([pending]));
      expect(await store.transaction((tx) => tx.countEffectFailure(pending.id))).toBe(1);
      expect(await store.transaction((tx) => tx.countEffectFailure(pending.id))).toBe(2);
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([pending]);
      await store.close();
    });

    it("has no instant for the next try of an effect that was never postponed", async () => {
      const store = await open();
      await store.transaction((tx) => tx.enqueue([effect("effect-1", "stream-a")]));
      await store.transaction((tx) => tx.countEffectFailure(EffectIdSchema.parse("effect-1")));
      const [pending] = await store.transaction((tx) => tx.pendingEffects());
      expect(pending).toBeDefined();
      expect(pending).not.toHaveProperty("retryAt");
      await store.close();
    });

    it("still hands out a postponed effect, with the instant of its next try, and only that one has it", async () => {
      const store = await open();
      const first = effect("effect-1", "stream-a");
      const second = effect("effect-2", "stream-b");
      await store.transaction((tx) => tx.enqueue([first, second]));
      await store.transaction((tx) => tx.postponeEffect(first.id, LATER));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([
        { ...first, retryAt: LATER },
        second,
      ]);
      await store.close();
    });

    it("takes a later postponement in place of an earlier one, and the same one twice as once", async () => {
      const store = await open();
      const pending = effect("effect-1", "stream-a");
      await store.transaction((tx) => tx.enqueue([pending]));
      await store.transaction((tx) => tx.postponeEffect(pending.id, SOON));
      await store.transaction((tx) => tx.postponeEffect(pending.id, LATER));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([{ ...pending, retryAt: LATER }]);
      await store.transaction((tx) => tx.postponeEffect(pending.id, LATER));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([{ ...pending, retryAt: LATER }]);
      await store.close();
    });

    it("has no instant for the next try of an effect once it is taken away, also after a process starts again", async () => {
      const first = await open();
      const [freed, other] = [effect("effect-1", "stream-a"), effect("effect-2", "stream-b")];
      await first.transaction((tx) => tx.enqueue([freed, other]));
      for (const { id } of [freed, other]) await first.transaction((tx) => tx.postponeEffect(id, LATER));
      await first.transaction((tx) => tx.postponeEffect(freed.id));
      await first.transaction((tx) => tx.postponeEffect(freed.id));
      const store = await again(first);
      const kept = await store.transaction((tx) => tx.pendingEffects());
      expect(kept).toStrictEqual([freed, { ...other, retryAt: LATER }]);
      await store.close();
    });

    it("keeps a completed effect completed when it is postponed, as a process that died in between does", async () => {
      const store = await open();
      const pending = effect("effect-1", "stream-a");
      await store.transaction((tx) => tx.enqueue([pending]));
      await store.transaction((tx) => tx.completeEffect(pending.id));
      await store.transaction((tx) => tx.postponeEffect(pending.id, LATER));
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([]);
      await store.close();
    });

    it("still has the first instant there is as the one of the next try, after a process starts again", async () => {
      const first = await open();
      const pending = effect("effect-1", "stream-a");
      const retryAt = InstantSchema.parse(0);
      await first.transaction((tx) => tx.enqueue([pending]));
      await first.transaction((tx) => tx.postponeEffect(pending.id, retryAt));
      const store = await again(first);
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([{ ...pending, retryAt }]);
      await store.close();
    });

    it("still has the instant of the next try after a process starts again", async () => {
      const first = await open();
      const pending = effect("effect-1", "stream-a");
      await first.transaction((tx) => tx.enqueue([pending]));
      await first.transaction((tx) => tx.postponeEffect(pending.id, LATER));
      const store = await again(first);
      expect(await store.transaction((tx) => tx.pendingEffects())).toEqual([{ ...pending, retryAt: LATER }]);
      await store.close();
    });
  });

  describeForgeSilenceInStore(name, open, again);
}

function describeForgeSilenceInStore(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  const silent = effect("effect-1", "stream-a");
  const other = effect("effect-2", "stream-b");

  async function openWithBothEffects(): Promise<WorkStore> {
    const store = await open();
    await store.transaction((tx) => tx.enqueue([silent, other]));
    return store;
  }

  function readPending(store: WorkStore): Promise<PendingEffect[]> {
    return store.transaction((tx) => tx.pendingEffects());
  }

  describe(`${name}, as the silence of the forge that an effect met`, () => {
    it("hands out the effect with its silence, asked once or twice, and no other effect has one", async () => {
      const store = await openWithBothEffects();
      expect(await readPending(store)).toStrictEqual([silent, other]);
      for (const _time of ["once", "twice"]) {
        await store.transaction((tx) => tx.recordForgeSilence(silent.id, SILENCE));
        expect(await readPending(store)).toStrictEqual([{ ...silent, forgeSilence: SILENCE }, other]);
      }
      await store.close();
    });

    it("keeps since when and the words of the first failure when a later one is recorded, also after a process starts again", async () => {
      const first = await openWithBothEffects();
      await first.transaction((tx) => tx.recordForgeSilence(silent.id, SILENCE));
      await first.transaction((tx) => tx.recordForgeSilence(silent.id, LATER_SILENCE));
      const store = await again(first);
      expect(await readPending(store)).toStrictEqual([{ ...silent, forgeSilence: SILENCE }, other]);
      await store.transaction((tx) => tx.recordForgeSilence(silent.id, LATER_SILENCE));
      expect(await readPending(store)).toStrictEqual([{ ...silent, forgeSilence: SILENCE }, other]);
      await store.close();
    });

    it("has none once it is taken away, asked once or twice, also after a process starts again, and then takes a new one", async () => {
      const first = await openWithBothEffects();
      for (const { id } of [silent, other])
        await first.transaction((tx) => tx.recordForgeSilence(id, SILENCE));
      await first.transaction((tx) => tx.recordForgeSilence(silent.id, undefined));
      await first.transaction((tx) => tx.recordForgeSilence(silent.id, undefined));
      const store = await again(first);
      const otherIsSilent = { ...other, forgeSilence: SILENCE };
      expect(await readPending(store)).toStrictEqual([silent, otherIsSilent]);
      await store.transaction((tx) => tx.recordForgeSilence(silent.id, LATER_SILENCE));
      expect(await readPending(store)).toStrictEqual([
        { ...silent, forgeSilence: LATER_SILENCE },
        otherIsSilent,
      ]);
      await store.close();
    });

    it("changes neither the count of failures nor the instant of the next try, recorded or taken away", async () => {
      const store = await openWithBothEffects();
      await store.transaction((tx) => tx.countEffectFailure(silent.id));
      await store.transaction((tx) => tx.postponeEffect(silent.id, LATER));
      await store.transaction((tx) => tx.recordForgeSilence(silent.id, SILENCE));
      expect(await readPending(store)).toStrictEqual([
        { ...silent, retryAt: LATER, forgeSilence: SILENCE },
        other,
      ]);
      expect(await store.transaction((tx) => tx.countEffectFailure(silent.id))).toBe(2);
      await store.transaction((tx) => tx.recordForgeSilence(silent.id, undefined));
      expect(await readPending(store)).toStrictEqual([{ ...silent, retryAt: LATER }, other]);
      expect(await store.transaction((tx) => tx.countEffectFailure(silent.id))).toBe(3);
      await store.close();
    });

    it("stays when a failure is counted and when the next try is postponed or its instant taken away", async () => {
      const store = await openWithBothEffects();
      await store.transaction((tx) => tx.recordForgeSilence(silent.id, SILENCE));
      expect(await store.transaction((tx) => tx.countEffectFailure(silent.id))).toBe(1);
      expect(await readPending(store)).toStrictEqual([{ ...silent, forgeSilence: SILENCE }, other]);
      await store.transaction((tx) => tx.postponeEffect(silent.id, LATER));
      expect(await readPending(store)).toStrictEqual([
        { ...silent, retryAt: LATER, forgeSilence: SILENCE },
        other,
      ]);
      await store.transaction((tx) => tx.postponeEffect(silent.id));
      expect(await readPending(store)).toStrictEqual([{ ...silent, forgeSilence: SILENCE }, other]);
      await store.close();
    });

    it("keeps a completed effect completed, recorded or taken away, as a process that died in between does", async () => {
      const store = await openWithBothEffects();
      await store.transaction((tx) => tx.completeEffect(silent.id));
      for (const silence of [SILENCE, undefined]) {
        await store.transaction((tx) => tx.recordForgeSilence(silent.id, silence));
        expect(await readPending(store)).toStrictEqual([other]);
      }
      await store.close();
    });
  });
}

import { EffectIdSchema, EffectSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { EffectsUnderWay } from "../effects-under-way.ts";

const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };

const asked = (id: string, effect: object, stream = "books"): PendingEffect => ({
  id: EffectIdSchema.parse(id),
  stream: StreamIdSchema.parse(stream),
  origin,
  effect: EffectSchema.parse(effect),
});

const notice = asked("notice", { kind: "Announce", ending: "parked" });
const remote = asked("remote", { kind: "AwaitChecks", ask: 7, purpose: "integration" });
const lastGates = asked("last-gates", { kind: "RunGates", ask: 8, purpose: "entry" });
const remoteAgain = asked("remote-again", { kind: "AwaitChecks", ask: 9, purpose: "integration" });
const lastGatesAgain = asked("last-gates-again", { kind: "RunGates", ask: 10, purpose: "entry" });
const localGates = asked("local-gates", { kind: "RunGates", ask: 11, purpose: "integration" });
const runOfMaps = asked("maps", { kind: "RunGates", ask: 3, purpose: "step" }, "maps");

describe("the effects to carry out next", () => {
  it.each([
    {
      when: "both rounds before the trunk are asked",
      pending: [remote, lastGates],
      next: ["remote", "last-gates"],
    },
    {
      when: "they are asked in the other order",
      pending: [lastGates, remote],
      next: ["last-gates", "remote"],
    },
    { when: "a notice was asked before them", pending: [notice, remote, lastGates], next: ["notice"] },
    {
      when: "each was asked twice",
      pending: [remote, lastGates, remoteAgain, lastGatesAgain],
      next: ["remote", "last-gates"],
    },
    { when: "other gates follow the wait", pending: [remote, localGates], next: ["remote"] },
    { when: "another stream asks too", pending: [notice, runOfMaps, remote], next: ["notice", "maps"] },
  ])("are the first of each stream, or its two sides: $when", ({ pending, next }) => {
    const chosen = new EffectsUnderWay().chooseNextOfEachStream(pending);
    expect(chosen.map(({ id }) => id)).toEqual(next);
  });

  it("leave out what is under way and all of its stream but the other side, until it ends", async () => {
    const underWay = new EffectsUnderWay();
    const ending = Promise.withResolvers<void>();
    const carried = underWay.keepUntilItEnds(remote, ending.promise);
    const chooseIds = (...pending: PendingEffect[]) =>
      underWay.chooseNextOfEachStream(pending).map(({ id }) => id);

    expect(chooseIds(remote, lastGates, runOfMaps)).toEqual(["last-gates", "maps"]);
    expect(chooseIds(remoteAgain)).toEqual([]);
    expect(chooseIds(localGates)).toEqual([]);
    ending.resolve();
    await carried;
    expect(chooseIds(remoteAgain)).toEqual(["remote-again"]);
  });
});

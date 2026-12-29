import { EffectIdSchema, EffectSchema, StreamIdSchema } from "@boros/kernel";
import { expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { CheckOnTrunkSchema, findStreamsAwayForTrunk } from "../check-on-trunk.ts";

const origin = { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id };
const passed = { kind: "passed", ...origin, trunk: FakeWorld.commit(0), timesAsked: 1 };
const red = { ...passed, kind: "red", foundAt: 1, askedAt: 1, printed: "2 tests failed" };

const checksOf = (id: string, stream: string): PendingEffect => ({
  id: EffectIdSchema.parse(id),
  stream: StreamIdSchema.parse(stream),
  origin,
  effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 3, purpose: "integration" }),
});

it("tells the streams that wait for any check, whether it refuses the trunk or passes there since, and those that came back from one", async () => {
  const { store } = testApplication({});
  const checks = [
    { ...red, gate: "verify", waiting: ["of-books"], returned: ["of-maps", "of-prices"] },
    { ...passed, gate: "static", waiting: ["of-prices"], returned: ["over"] },
  ];
  const pending = ["books", "maps", "prices", "pens"].map((stream) => checksOf(`of-${stream}`, stream));
  const away = await store.transaction(async (tx) => {
    for (const check of checks) await tx.keepCheckOnTrunk(CheckOnTrunkSchema.parse(check));
    return findStreamsAwayForTrunk(tx, pending);
  });
  expect(away).toEqual({ waiting: new Set(["books", "prices"]), returned: new Set(["maps", "prices"]) });
});

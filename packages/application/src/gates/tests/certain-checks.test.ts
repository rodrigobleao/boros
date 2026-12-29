import { type GateOutcome, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { remotelyChecked } from "../remote-checks.ts";

const checked = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", certain: ["static", "mutation"] },
});
const asksAgainOnce = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 1 } });
const asksAgainTwice = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 2 } });

const CLOSING_LINES = "Mutation: 3 wrong changes were not noticed.\nsrc/price.ts:12 `<` for `<=`";

async function deliverWithChecksRefusingFirst(refusals: readonly GateOutcome[], policy = asksAgainOnce) {
  const checks = new FakeChecks();
  checks.onChecks = () => refusals[checks.judged.length - 1] ?? { kind: "passed" };
  const app = testApplication({ project: checked, checks, policy });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const events = (await historyOf(app, stream)).map(({ body }) => body);
  const refusalEvents = events.flatMap((body) =>
    body.type === "GatesAskedAgain" || body.type === "GatesFailed" ? [[body.type, body.gate]] : [],
  );
  const runs = app.world.requests.filter(({ purpose }) => purpose === "implement");
  return { status: (await statusOf(app, stream)).status, refusalEvents, runs };
}

const refusedBy = (gate: string): GateOutcome => ({ kind: "failed", gate, detail: CLOSING_LINES });

describe("the refusal of a check at the remote that a certain name covers", () => {
  it.each(["mutation", "mutation shard 3", "mutation (3)"])(
    "counts at once when it is %s, however patient the policy is, and the next run is told its name and closing lines",
    async (gate) => {
      const { status, refusalEvents, runs } = await deliverWithChecksRefusingFirst(
        [refusedBy(gate)],
        asksAgainTwice,
      );

      expect(status).toBe("merged");
      expect(refusalEvents).toEqual([["GatesFailed", gate]]);
      expect(runs).toHaveLength(2);
      const told = `${runs[1]?.brief.opening}\n${runs[1]?.brief.followUp}`;
      expect(told).toContain(`the check ${gate} refused it`);
      expect(told).toContain(CLOSING_LINES);
    },
  );

  it.each(["mutation", "mutation shard 3"])(
    "is asked again once when it is %s and the checks said that it is not certain",
    async (gate) => {
      const unsure: GateOutcome = { kind: "failed", gate, detail: "It ran out of time.", certain: false };
      const { status, refusalEvents, runs } = await deliverWithChecksRefusingFirst([unsure]);

      expect(status).toBe("merged");
      expect(refusalEvents).toEqual([["GatesAskedAgain", gate]]);
      expect(runs).toHaveLength(1);
    },
  );
});

describe("the refusal of a check at the remote that no certain name covers", () => {
  it.each(["verify", "mutation-report", "mutations", "whole mutation shard 3"])(
    "is asked again once when it is %s, and counts when it refuses again",
    async (gate) => {
      const { status, refusalEvents, runs } = await deliverWithChecksRefusingFirst([
        refusedBy(gate),
        refusedBy(gate),
      ]);

      expect(status).toBe("merged");
      expect(refusalEvents).toEqual([
        ["GatesAskedAgain", gate],
        ["GatesFailed", gate],
      ]);
      expect(runs).toHaveLength(2);
    },
  );

  it("stays as the checks said it when the project names no checks at all", async () => {
    const checks = new FakeChecks();
    checks.onChecks = () => refusedBy("mutation");
    const app = testApplication({ project: TEST_PROJECT, checks });
    await app.world.prepare(TEST_PROJECT, stream);

    const outcome = await remotelyChecked(app, TEST_PROJECT, stream, FakeWorld.commit(0));
    expect(outcome).toEqual({ ...refusedBy("mutation"), trunkUnder: app.world.trunk });
  });
});

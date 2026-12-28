import { type Finding, PolicySchema } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Brief } from "../../agent/run-contract.ts";
import { runUntilIdle } from "../../service/run.ts";
import { APPROVED } from "../../testing/endings.ts";
import { type FakeWorld, testApplication } from "../../testing/fakes.ts";
import {
  EVERY_CHANGE_IS_READ,
  FILE_OF_THE_STREAM,
  replantings,
  runsOfSteps,
} from "../../testing/newer-trunk.ts";
import { oneStep, plan, statusOf, stream } from "../../testing/requests.ts";

const MOST_REFUSALS = 3;

const words = fc.stringMatching(/^[a-z]{1,12}( [a-z]{1,12}){0,3}$/);
const finding: fc.Arbitrary<Finding> = fc.record(
  {
    path: words.map((name) => `src/${name.replaceAll(" ", "/")}.ts`),
    line: fc.integer({ min: 1, max: 900 }),
    problem: words,
    evidence: words,
    needsCurrentTrunk: fc.constant(true as const),
  },
  { requiredKeys: ["path", "problem", "evidence"], noNullPrototype: true },
);
const refusal = fc.record({
  findings: fc.array(finding, { minLength: 1, maxLength: 4 }),
  trunk: fc.constantFrom("did not move", "gained a file", "changed the same lines"),
});
type Refusal = typeof refusal extends fc.Arbitrary<infer Value> ? Value : never;

function moveTrunk(world: FakeWorld, how: Refusal["trunk"], reading: number): void {
  if (how === "did not move") return;
  const path = how === "gained a file" ? `src/entered-${reading}.ts` : FILE_OF_THE_STREAM;
  world.memory.repository.land(path, `what entered before the reading ${reading}\n`);
}

function policyWhoseLastRepairIs(byTheRescue: boolean, refusals: number) {
  const { routes } = EVERY_CHANGE_IS_READ;
  return PolicySchema.parse({
    ...EVERY_CHANGE_IS_READ,
    review: { fromTier: "T0", maxRounds: byTheRescue ? refusals : MOST_REFUSALS + 1 },
    routes: byTheRescue ? { ...routes, rescue: { runtime: "fake", model: "the-strongest" } } : routes,
  });
}

function repairsExpected(refusals: readonly Refusal[]) {
  let [isTrunkPast, clashes] = [false, false];
  return refusals.map(({ findings, trunk }) => {
    isTrunkPast ||= trunk !== "did not move";
    clashes ||= trunk === "changed the same lines";
    const isPutOnTrunk = isTrunkPast && findings.some(({ needsCurrentTrunk }) => needsCurrentTrunk);
    const expected = { findings, isPutOnTrunk, clashes: isPutOnTrunk && clashes };
    if (isPutOnTrunk) [isTrunkPast, clashes] = [false, false];
    return expected;
  });
}

async function carryOutRefusals(refusals: readonly Refusal[], byTheRescue: boolean) {
  const app = testApplication({ policy: policyWhoseLastRepairIs(byTheRescue, refusals.length) });
  const areOnTrunk: boolean[] = [];
  app.world.onRun = () => {
    areOnTrunk.push(app.world.memory.trunkCommitUnder(stream) === app.world.trunk);
    return { kind: "succeeded", summary: "done" };
  };
  let readings = 0;
  app.world.onReview = () => {
    const refused = refusals[readings++];
    if (refused === undefined) return APPROVED;
    moveTrunk(app.world, refused.trunk, readings);
    return { verdict: "reject", findings: refused.findings };
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const repairs = runsOfSteps(app).slice(1);
  return { app, repairs, areRepairsOnTrunk: areOnTrunk.slice(1) };
}

function linesOfFinding({ path, line, problem, evidence }: Finding): string {
  const where = line === undefined ? path : `${path}:${line}`;
  return `. ${where}: ${problem}\n   What shows it: ${evidence}\n`;
}

type Repair = ReturnType<typeof repairsExpected>[number];

function expectRunToldOf({ findings, isPutOnTrunk, clashes }: Repair, brief: Brief | undefined): void {
  for (const told of [brief?.opening ?? "", brief?.followUp ?? ""]) {
    for (const each of findings) expect(told).toContain(linesOfFinding(each));
    expect(told.includes("The trunk took other work since")).toBe(isPutOnTrunk);
    expect(told.includes(`${FILE_OF_THE_STREAM}, line 1: <<<<<<<`)).toBe(clashes);
  }
}

describe("the runs that answer the refusals of a review", () => {
  it("are each told every finding, and of the newer trunk and the clash when there is one, whoever answers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(refusal, { minLength: 1, maxLength: MOST_REFUSALS }),
        fc.boolean(),
        async (refusals, byTheRescue) => {
          const { app, repairs, areRepairsOnTrunk } = await carryOutRefusals(refusals, byTheRescue);

          const expected = repairsExpected(refusals);
          for (const [index, repair] of expected.entries()) {
            expectRunToldOf(repair, repairs[index]?.brief);
            if (repair.isPutOnTrunk) expect(areRepairsOnTrunk[index]).toBe(true);
          }
          const clashesAtTheTrunk = repairs.length - refusals.length;
          const put = expected.filter(({ isPutOnTrunk }) => isPutOnTrunk).length;
          expect(replantings(app)).toHaveLength(put + clashesAtTheTrunk);
          expect((await statusOf(app, stream)).status).toBe("merged");
        },
      ),
    );
  });
});

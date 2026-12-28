import { InstantSchema, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import { historyOfBodies, opened, parked, planned } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";
import { readFactKey } from "../evidence-fact.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;

const ofKind = (kind: string, ...histories: StoredEvent[][]) =>
  evidenceOf(TEST_PROJECT.id, histories, NOW).facts.filter((fact) => fact.startsWith(`${kind}: `));

const review = (path: string, problem: string) => ({
  type: "ReviewRejected",
  round: 1,
  usage: NO_USAGE,
  findings: [{ path, problem, evidence: "The test fails." }],
});

const assumedOf = (assumption: string) =>
  ofKind(
    "assumed",
    historyOfBodies("books", [
      [SINCE, planned([assumption])],
      [SINCE + 1, parked("No.")],
    ]),
  );

const TAKEN = " » its planner took this for granted";

describe("a fact whose subject is long", () => {
  it("is cut to the length of a line, after the words of its subject that fit and before what follows its mark", () => {
    const folder = `src/${"d".repeat(190)}`;
    const files = historyOfBodies("books", [
      [SINCE, opened],
      [SINCE + 1, review(`${folder}/a.ts`, "It is wrong.")],
      [SINCE + 2, review(`${folder}/b.ts`, `It is wrong: ${"w".repeat(400)}`)],
    ]);
    const [one, other] = ofKind("review", files);
    expect([one, other].map((line) => readFactKey(line ?? ""))).toEqual([
      `review: ${folder}/a.ts`,
      `review: ${folder}/b.ts`,
    ]);
    expect(one).toBe(`review: ${folder}/a.ts » 1 finding in 1 stream. The last one: It is wrong.`);
    expect(other).toHaveLength(300);
    expect(
      other?.startsWith(`review: ${folder}/b.ts » 1 finding in 1 stream. The last one: It is wrong: www`),
    ).toBe(true);
    expect(other?.endsWith("www [cut]")).toBe(true);

    expect(assumedOf("y".repeat(230))).toEqual([`assumed: books: ${"y".repeat(230)}${TAKEN}`]);
    expect(assumedOf("y".repeat(248))).toEqual([`assumed: books: ${"y".repeat(248)}${TAKEN}`]);
    expect(assumedOf("y".repeat(248))[0]).toHaveLength(300);
    expect(assumedOf("y".repeat(249))).toEqual([`assumed: books: ${"y".repeat(242)} [cut]${TAKEN}`]);
  });
});

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_NAMED_PATH_CHARS } from "../decide/decide-change.ts";
import { MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { assess, type Change, isAtLeast, MAX_CHANGED_PATH_CHARS } from "../plan/risk.ts";
import { PolicySchema } from "../policy/policy.ts";
import { StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  changed,
  clashed,
  letIn,
  NAMED_CHANGES,
  passed,
  ran,
  reviewing,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { commitNumber } from "../testing/walk.ts";

/** A policy that lets nothing but text into the trunk by itself, and reviews from T2. */
const STRICT = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
const { manifest, secret, fewerTests, guide } = NAMED_CHANGES;
const REPAIRED = commitNumber(9);

/** The words of a stream that parked waiting for an authorization. */
function detailOf(state: StreamState): string {
  if (state.status !== "parked" || state.reason !== "needs_authorization") throw new Error(state.status);
  return state.detail;
}

/** The words of a stream that holds nothing, whose change is this one. */
function waitingFor(change: Change): string {
  return detailOf(told(STRICT, reviewing(STRICT, change), approved).after);
}

/** The words of a stream whose change was let in, and then repaired as this one for a trunk that took the same lines first. */
function repairedAs(first: Change, repair: Change): string {
  const repaired = [clashed, start, ran, passed, { ...sealed, commit: REPAIRED }, changed(repair)];
  return detailOf(told(STRICT, letIn(STRICT, first), ...repaired, approved).after);
}

/** The files of its judges that a change touches. */
function judgeFilesOf(change: Change): string[] {
  const judges = assess(change, STRICT.risk).judges;
  return [...(judges?.checks ?? []), ...(judges?.tests ?? [])];
}

describe("a change that was let in, repaired and parked again", () => {
  it("names a tier above the one that was let in, and both tiers", () => {
    expect(repairedAs(manifest, secret)).toBe(
      "The change is T3, above the T0 that this request lets into the trunk by itself. .env.production is T3. It is T3 now, and was T2 when it was let in. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
    );
  });

  it("names the first file of its judges that the change that was let in did not touch", () => {
    expect(repairedAs(manifest, guide)).toContain(
      "AGENTS.md decides how a change is judged. It touches AGENTS.md, which judges it, and the change that was let in did not. Ask again",
    );
    expect(repairedAs(guide, fewerTests)).toContain("It touches src/model.test.ts, which judges it");
  });

  it("says what is new since the word of the owner, and nothing else, whatever was let in and whatever it became", async () => {
    const judged = fc.constantFrom(manifest, secret, fewerTests, guide);
    await fc.assert(
      fc.property(judged, judged, (first, repair) => {
        const [before, after] = [assess(first, STRICT.risk).tier, assess(repair, STRICT.risk).tier];
        const touched = new Set(judgeFilesOf(first));
        const file = judgeFilesOf(repair).find((path) => !touched.has(path));
        // A repair in which nothing is new goes on under the word of the owner: it does not park.
        fc.pre(!isAtLeast(before, after) || file !== undefined);
        const words = repairedAs(first, repair);
        const higher = `It is ${after} now, and was ${before} when it was let in.`;
        expect(words.includes(higher)).toBe(!isAtLeast(before, after));
        expect(words.includes(`It touches ${file}, which judges it`)).toBe(file !== undefined);
        expect(words.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
      }),
    );
  });

  it("names a file of its judges whole up to a length, and cuts it with a mark one character past it", () => {
    const checkOf = (chars: number) => {
      const path = `src/${"a".repeat(chars - "src/".length)}`;
      return { path, words: repairedAs(manifest, { paths: [path], runByGates: [path], lines: 1 }) };
    };
    const whole = checkOf(MAX_NAMED_PATH_CHARS);
    expect(whole.words).toContain(`It touches ${whole.path}, which judges it`);
    const longer = checkOf(MAX_NAMED_PATH_CHARS + 1);
    const cut = longer.path.slice(0, MAX_NAMED_PATH_CHARS - "...".length);
    expect(longer.words).toContain(`It touches ${cut}..., which judges it`);
  });

  it("fits in what an event holds when the file and what set the tier are as long as a path may be", () => {
    const long = `infra/${"a".repeat(MAX_CHANGED_PATH_CHARS - "infra/".length)}`;
    const words = repairedAs(manifest, { paths: [long], runByGates: [long], lines: 1 });
    expect(words).toContain("It is T3 now, and was T2 when it was let in.");
    expect(words).toMatch(/It touches infra\/a+\.\.\., which judges it/);
    expect(words.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
    const parked = { type: "StreamParked", reason: "needs_authorization", detail: words };
    expect(StreamEventSchema.safeParse(parked).success).toBe(true);
  });
});

describe("a stream that holds nothing of what was let in", () => {
  it("parks with the words it had before boros kept what was let in", () => {
    expect(waitingFor(secret)).toBe(
      "The change is T3, above the T0 that this request lets into the trunk by itself. .env.production is T3. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
    );
  });
});

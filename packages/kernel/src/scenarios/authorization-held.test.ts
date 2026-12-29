import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { assess, type Change, isAtLeast, MAX_NAMED_JUDGES } from "../plan/risk.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { letInPolicy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  changed,
  clashed,
  effectsOfTurn,
  letIn,
  movedUnder,
  NAMED_CHANGES,
  passed,
  ran,
  reviewing,
  SEALED,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { apply, askOf, commitNumber, type Turn } from "../testing/walk.ts";

/** A policy that lets nothing but text into the trunk by itself, and reviews from T2. */
const STRICT = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
const { text, manifest, secret, fewerTests, guide } = NAMED_CHANGES;
const REPAIRED = commitNumber(9);
const REPAIRED_AGAIN = commitNumber(10);
/** What the words of a stream that parks say of a list of judges that may leave files out. */
const UNNAMED =
  "It touches more files of its judges than can be named, so it may touch one that the change that was let in did not.";

/**
 * Code of the project, larger than a change that enters by itself: T2 under the default policy, as
 * are the tiers and the judges of the changes below, and it touches none of its judges.
 */
const large: Change = { paths: ["src/model.ts"], lines: 900 };
/** Ordinary code: T1, and it touches none of its judges. */
const code: Change = { paths: ["src/model.ts"], lines: 12 };
/** The manifest alone, which judges the change, as the manifest and code did: T2. */
const manifestAlone: Change = { paths: ["package.json"], lines: 2 };

/** The changes a repair may become, from text that nobody runs to a secret. */
const REPAIRS = [text, code, large, manifest, manifestAlone, secret, fewerTests, guide];

/** The change that was let in, repaired as `change` for a trunk that moved, read and approved. */
function approvedRepair(limits: Policy, before: StreamState, clash: boolean, change: Change): Turn {
  const repair = [start, ran, passed, { ...sealed, commit: REPAIRED }, changed(change), approved];
  return told(limits, before, ...movedUnder(limits, clash), ...repair);
}

/** A change that touches this many checks, each run by a gate by its name. */
function checks(count: number): Change {
  const paths = Array.from({ length: count }, (_, index) => `scripts/check-${index}.sh`);
  return { paths, runByGates: paths, lines: count };
}

/** A change that takes lines from this many tests. */
function tests(count: number): Change {
  const paths = Array.from({ length: count }, (_, index) => `src/part-${index}.test.ts`);
  return { paths, tookFrom: paths, lines: count };
}

/** The files of its judges that a change touches. */
function judgeFilesOf(change: Change, limits: Policy): string[] {
  const judges = assess(change, limits.risk).judges;
  return [...(judges?.checks ?? []), ...(judges?.tests ?? [])];
}

describe("the repair of a change that was let in, for a trunk that took other work first", () => {
  it.each([
    ["a clash of lines", true],
    ["gates that refuse it once it is put on the trunk again", false],
  ])(
    "after %s, goes to the trunk under the word given at the earlier commit, and nobody is asked",
    (_, clash) => {
      const turn = approvedRepair(STRICT, letIn(STRICT, secret), clash, secret);
      expect(turn.command.type).toBe("ReportReview");
      expect(turn.events).toStrictEqual([
        { type: "ReviewPassed", round: 1, usage: approved.usage },
        { type: "AuthorizationHeld", head: REPAIRED, from: SEALED },
      ]);
      expect(turn.after).toMatchObject({ status: "integrating", head: REPAIRED, letIn: { head: SEALED } });
      expect(effectsOfTurn(turn)).toStrictEqual([
        { kind: "Integrate", ask: askOf(turn.after), head: REPAIRED },
      ]);
    },
  );

  it.each([
    ["a lower tier", secret, large],
    ["a lower tier still above what the request lets in", secret, code],
    ["the same tier and the same file of its judges", manifest, manifest],
    ["fewer of the files of its judges", manifest, manifestAlone],
    ["as many checks as can be named, less one", checks(MAX_NAMED_JUDGES - 1), checks(MAX_NAMED_JUDGES - 1)],
    ["as many tests as can be named, less one", tests(MAX_NAMED_JUDGES - 1), tests(MAX_NAMED_JUDGES - 1)],
  ])("holds the word for %s", (_, first, repair) => {
    const turn = approvedRepair(STRICT, letIn(STRICT, first), true, repair);
    expect(turn.events.at(-1)).toStrictEqual({ type: "AuthorizationHeld", head: REPAIRED, from: SEALED });
    expect(turn.after).toMatchObject({ status: "integrating", head: REPAIRED });
  });

  it.each([
    ["a higher tier", large, secret, "It is T3 now, and was T2 when it was let in."],
    [
      "a file of its judges that the change that was let in did not touch",
      secret,
      guide,
      "It touches AGENTS.md",
    ],
    [
      "a test that the change that was let in did not take from",
      manifest,
      fewerTests,
      "It touches src/model.test.ts",
    ],
    [
      "a list of checks that is full, and may leave some out",
      checks(MAX_NAMED_JUDGES),
      checks(MAX_NAMED_JUDGES),
      UNNAMED,
    ],
    [
      "a list of tests that is full, and may leave some out",
      tests(MAX_NAMED_JUDGES),
      tests(MAX_NAMED_JUDGES),
      UNNAMED,
    ],
  ])("parks for %s, and says what is new", (_, first, repair, news) => {
    const turn = approvedRepair(STRICT, letIn(STRICT, first), true, repair);
    expect(turn.events.map(({ type }) => type)).toStrictEqual(["ReviewPassed", "StreamParked"]);
    expect(turn.after).toMatchObject({ status: "parked", reason: "needs_authorization" });
    const detail = turn.after.status === "parked" ? turn.after.detail : "";
    expect(detail).toContain(news);
    expect(detail.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
    // What it names is said once, and a file it names that is new is reason enough.
    expect(detail.split(news)).toHaveLength(2);
    expect(detail.includes(UNNAMED)).toBe(news === UNNAMED);
  });

  it("names the new file of a full list of judges, and not the files it may leave out", () => {
    const named = { ...checks(MAX_NAMED_JUDGES), paths: ["AGENTS.md", ...checks(MAX_NAMED_JUDGES).paths] };
    const turn = approvedRepair(STRICT, letIn(STRICT, checks(MAX_NAMED_JUDGES)), true, named);
    const detail = turn.after.status === "parked" ? turn.after.detail : "";
    expect(detail).toContain(
      "It touches AGENTS.md, which judges it, and the change that was let in did not.",
    );
    expect(detail).not.toContain(UNNAMED);
  });

  it("needs no word when its tier is one the request lets in by itself", () => {
    const turn = approvedRepair(STRICT, letIn(STRICT, secret), true, text);
    expect(turn.events.map(({ type }) => type)).toStrictEqual(["ReviewPassed"]);
    expect(turn.after).toMatchObject({ status: "integrating", head: REPAIRED });
  });

  it("is compared with the change that was let in after each clash, and not with the repair before", () => {
    const patient = PolicySchema.parse({ ...STRICT, maxAttemptsPerStep: 3 });
    const held = approvedRepair(patient, letIn(patient, secret), true, large).after;
    const again = [
      clashed,
      start,
      ran,
      passed,
      { ...sealed, commit: REPAIRED_AGAIN },
      changed(secret),
      approved,
    ];
    const turn = told(patient, held, ...again);
    expect(turn.events.at(-1)).toStrictEqual({
      type: "AuthorizationHeld",
      head: REPAIRED_AGAIN,
      from: SEALED,
    });
  });

  it("waits for the trunk under an ask of its own: a report to the ask under which the review passed does not count", () => {
    const turn = approvedRepair(STRICT, letIn(STRICT, secret), true, secret);
    const merged = { kind: "merged", commit: REPAIRED } as const;
    const late = { type: "ReportIntegration", ask: askOf(turn.before) + 1, outcome: merged } as const;
    expect(apply(turn.after, late, STRICT).events).toStrictEqual([]);
    const now = { ...late, ask: askOf(turn.after) };
    expect(apply(turn.after, now, STRICT).events).toStrictEqual([{ type: "StreamMerged", commit: REPAIRED }]);
  });

  it("holds the word exactly when the repair is not higher and touches no file of its judges that the change let in did not", async () => {
    await fc.assert(
      fc.property(
        letInPolicy,
        fc.constantFrom(secret, manifest, large),
        fc.constantFrom(...REPAIRS),
        fc.boolean(),
        (limits, first, repair, clash) => {
          const [before, after] = [assess(first, limits.risk).tier, assess(repair, limits.risk).tier];
          fc.pre(!isAtLeast(limits.risk.autonomy, before));
          const touched = new Set(judgeFilesOf(first, limits));
          const fresh = judgeFilesOf(repair, limits).some((path) => !touched.has(path));
          const turn = approvedRepair(limits, letIn(limits, first), clash, repair);
          const [passing, ...rest] = turn.events;
          expect(passing?.type).toBe("ReviewPassed");
          if (isAtLeast(limits.risk.autonomy, after)) expect(rest).toStrictEqual([]);
          else if (isAtLeast(before, after) && !fresh) {
            expect(rest).toStrictEqual([{ type: "AuthorizationHeld", head: REPAIRED, from: SEALED }]);
          } else expect(rest).toMatchObject([{ type: "StreamParked", reason: "needs_authorization" }]);
          expect(turn.after.status).toBe(rest[0]?.type === "StreamParked" ? "parked" : "integrating");
        },
      ),
    );
  });
});

describe("a stream let in by a log written before boros kept what was let in", () => {
  it("parks again after the repair, and waits for the word of its owner as before", () => {
    const old = StreamEventSchema.parse({ type: "StreamAuthorized", head: SEALED });
    const waiting = told(STRICT, reviewing(STRICT, secret), approved).after;
    const after = evolve(waiting, old);
    const turn = approvedRepair(STRICT, after, true, secret);
    expect(turn.events.map(({ type }) => type)).toStrictEqual(["ReviewPassed", "StreamParked"]);
    expect(turn.after).toMatchObject({ status: "parked", reason: "needs_authorization" });
  });
});

describe("the log of an authorization that held", () => {
  const held = { type: "AuthorizationHeld", head: REPAIRED, from: SEALED } as const;

  it("is read back as it was written", () => {
    expect(StreamEventSchema.parse(held)).toStrictEqual(held);
  });

  it("follows only a stream that goes to the trunk at that commit and holds what was let in at the other", () => {
    const passing = approvedRepair(STRICT, letIn(STRICT, secret), true, secret);
    const integrating = evolve(passing.before, passing.events[0] ?? held);
    expect(integrating).toMatchObject({ status: "integrating", head: REPAIRED });
    // It changes nothing but the number of the ask: the stream asks the trunk again, under a new one.
    expect(evolve(integrating, held)).toStrictEqual({ ...integrating, ask: askOf(integrating) + 1 });
    const inconsistent = { status: "inconsistent", event: "AuthorizationHeld" };
    expect(evolve(integrating, { ...held, head: REPAIRED_AGAIN })).toMatchObject(inconsistent);
    expect(evolve(integrating, { ...held, from: REPAIRED_AGAIN })).toMatchObject(inconsistent);
    expect(evolve(passing.before, held)).toMatchObject({ ...inconsistent, previous: "reviewing" });
    // Ordinary code enters by itself under the usual policy, and was never let in by anyone.
    const unheld = reviewing(TEST_POLICY, code);
    expect(unheld).toMatchObject({ status: "integrating", head: SEALED, letIn: undefined });
    expect(evolve(unheld, { ...held, head: SEALED })).toMatchObject(inconsistent);
  });
});

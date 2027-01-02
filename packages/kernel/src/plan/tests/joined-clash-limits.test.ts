import { describe, expect, it } from "vitest";
import { type Effect, EffectSchema } from "../../effects/effects.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { joined, joiningBeingRead, joiningJudgedByGates } from "../../testing/joined-clashes.ts";
import { atItsLimits, filled } from "../../testing/limits.ts";
import { addressed, effectsOfTurn, passed, refusedForGood, rejected, told } from "../../testing/telling.ts";
import { MAX_NAMED_CLASHING_PATHS } from "../clashing-paths.ts";
import { MAX_GATE_NAME_CHARS, MAX_SUMMARY_CHARS } from "../plan.ts";
import { MAX_FINDINGS } from "../run.ts";

const COMMIT = "1".repeat(40);
const COMMITS = { head: COMMIT, from: COMMIT, onto: COMMIT };
const FILES = { count: 1, paths: ["src/a.ts"] };
const FINDING = { path: "src/a.ts", problem: "It is read too early.", evidence: "It is 0." };
const undoneBy = (refusal: unknown) => ({ type: "JoiningUndone", ...COMMITS, refusal });
const isEvent = (body: object) => StreamEventSchema.safeParse(body).success;
const isCommand = (body: object) => StreamCommandSchema.safeParse(body).success;
const isEffect = (body: object) => EffectSchema.safeParse(body).success;

function effectOf(kind: Effect["kind"], effects: readonly Effect[]): Effect {
  const asked = effects.find((effect) => effect.kind === kind);
  if (asked === undefined) throw new Error(`No ${kind} was asked.`);
  return asked;
}

const INTEGRATE = effectOf(
  "Integrate",
  effectsOfTurn(told(TEST_POLICY, joiningJudgedByGates(), ...refusedForGood)),
);
const REVIEW = effectOf("ReviewChange", effectsOfTurn(told(TEST_POLICY, joiningJudgedByGates(), passed)));

const HOLDERS_OF_COMMITS = [
  {
    name: "the report of a joining",
    isRead: (commits: object) =>
      isCommand({
        type: "ReportIntegration",
        ask: 1,
        outcome: { kind: "joined", ...commits, files: FILES },
      }),
  },
  {
    name: "the event of a joining",
    isRead: (commits: object) => isEvent({ type: "ClashJoined", ...commits, files: FILES }),
  },
  {
    name: "the event of a joining undone",
    isRead: (commits: object) => isEvent({ ...undoneBy({ kind: "clashed_again" }), ...commits }),
  },
  {
    name: "the ask for the trunk after a joining undone",
    isRead: (commits: object) => isEffect({ ...INTEGRATE, joiningUndone: commits }),
  },
  {
    name: "the ask for the review of joined places",
    isRead: (commits: object) => isEffect({ ...REVIEW, joined: commits }),
  },
];

describe.each(HOLDERS_OF_COMMITS)("the commits that $name names", ({ isRead }) => {
  it("are three, and each is a whole commit id", () => {
    expect(isRead(COMMITS)).toBe(true);
    for (const name of ["head", "from", "onto"]) {
      expect(isRead({ ...COMMITS, [name]: "main" })).toBe(false);
      expect(isRead({ ...COMMITS, [name]: undefined })).toBe(false);
    }
  });
});

describe("what the log takes of a joining", () => {
  it("names the files that were joined, counted as those of a clash are", () => {
    const report = (files: unknown) => ({ ...joined, outcome: { ...joined.outcome, files } });
    for (const files of [undefined, { count: 0, paths: [] }, { count: 1, paths: ["a.ts", "b.ts"] }]) {
      expect(isCommand(report(files))).toBe(false);
      expect(isEvent({ type: "ClashJoined", ...COMMITS, files })).toBe(false);
    }
    const full = atItsLimits(addressed(joiningJudgedByGates(), joined));
    expect(full).toHaveProperty("outcome.files.paths.length", MAX_NAMED_CLASHING_PATHS);
    expect(isCommand(full)).toBe(true);
  });

  it("says who reads the joined places, and one of three things that come next", () => {
    const asked = { type: "JoinedReviewAsked", reviewer: { runtime: "claude" }, next: "checks" };
    expect(isEvent(asked)).toBe(true);
    expect(isEvent({ ...asked, next: "merge" })).toBe(false);
    expect(isEvent({ ...asked, reviewer: undefined })).toBe(false);
  });

  it("says why a joining was undone within the limits of who refused it", () => {
    const gate = { kind: "gate", gate: filled("g", MAX_GATE_NAME_CHARS), detail: "" };
    expect(isEvent(undoneBy(gate))).toBe(true);
    expect(isEvent(undoneBy({ ...gate, gate: `${gate.gate}g` }))).toBe(false);
    expect(isEvent(undoneBy({ kind: "review", findings: [] }))).toBe(false);
    expect(isEvent(undoneBy({ kind: "review", findings: Array(MAX_FINDINGS).fill(FINDING) }))).toBe(true);
    expect(isEvent(undoneBy({ kind: "review", findings: Array(MAX_FINDINGS + 1).fill(FINDING) }))).toBe(
      false,
    );
    const why = filled("w", MAX_SUMMARY_CHARS);
    expect(isEvent(undoneBy({ kind: "no_verdict", why }))).toBe(true);
    expect(isEvent(undoneBy({ kind: "no_verdict", why: `${why}w` }))).toBe(false);
    expect(isEvent(undoneBy({ kind: "nobody" }))).toBe(false);
  });

  it("holds the longest refusal that a review may give, in the event and in the feedback of a later clash", () => {
    const longest = atItsLimits(addressed(joiningBeingRead(), rejected));
    const { events } = told(TEST_POLICY, joiningBeingRead(), longest);
    const refusal = events.flatMap((event) => (event.type === "JoiningUndone" ? [event.refusal] : []))[0];
    expect(events.every(isEvent)).toBe(true);
    const retry = { type: "StepRetryGranted", step: 0, attempt: 2, rescue: false, clean: false };
    expect(isEvent({ ...retry, feedback: { kind: "conflict", joiningRefused: refusal } })).toBe(true);
    expect(isEvent({ ...retry, feedback: { kind: "conflict", joiningRefused: { kind: "nobody" } } })).toBe(
      false,
    );
  });
});

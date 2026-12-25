import { type CommitId, GateNameSchema, type GateOutcome } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../project.ts";
import type { CommitStanding, RemoteChecks } from "../remote-checks.ts";
import type { RanCheck } from "./checks.ts";

export type ChecksUnderTest = {
  readonly checks: RemoteChecks;
  /** A project that names checks at its remote, and lets a check that was not judged be run again. */
  readonly project: ProjectConfig;
  /**
   * A commit is taken to the remote, which runs these checks on it in this order, or none. A check
   * that is named twice was run twice. Answers the commit.
   */
  commit(checks: readonly RanCheck[]): CommitId | Promise<CommitId>;
  /** How many times anything was started again at the remote, so far, where that can be told. */
  readonly startedOver?: () => number | Promise<number>;
};

/** The why of a refusal, the way a check would print it. */
const WHY = "3 tests failed in the cart";

/** The name of a job of a matrix, as a forge gives them: far longer than a gate name holds. */
const LONG_NAME = "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16) / ".padEnd(200, "x");

/** The gate name the long name is reported under, written out: worked out, it would be wrong with the sides. */
const LONG_NAME_GATE = "build / test (ubuntu-latest, node 22, pnpm 9, postgres [cut]";

/** The detail of a refusal, which only says something of a gate that refused. */
function refusalOf(outcome: GateOutcome): { gate: string; detail: string } {
  if (outcome.kind !== "failed") throw new Error("The checks did not refuse the work.");
  return { gate: outcome.gate, detail: outcome.detail };
}

/** What a judgement said when it failed, or nothing when it answered. */
function failureOf(judgement: Promise<GateOutcome>): Promise<string | undefined> {
  return judgement.then(
    () => undefined,
    (thrown: unknown) => String(thrown),
  );
}

/**
 * What all checks at a remote owe the application, whatever stands behind them. An adapter calls this
 * from its own tests, with a remote that needs no network.
 */
export function describeRemoteChecks(
  name: string,
  make: () => ChecksUnderTest | Promise<ChecksUnderTest>,
): void {
  describe(`${name}, as the checks at a remote`, () => {
    it("pass when every check ended well", async () => {
      const { checks, project, commit } = await make();
      const done = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
        { kind: "ended-well", name: "mutation" },
      ]);
      expect(await checks.judge(project, done)).toEqual({ kind: "passed" });
    });

    it("refuse the work with the name of the check that refused it and what is known of why", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
    });

    it("name the same check whichever order they are listed in, when several refused the work", async () => {
      // A use case marks a refusal certain by the name of its gate, so every side must name the same one.
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "mutation", why: WHY },
      ]);
      expect(refusalOf(await checks.judge(project, refused)).gate).toBe("mutation");
    });

    it("fail, and refuse nothing, for a commit that no check was started for: nothing judged it", async () => {
      const { checks, project, commit } = await make();
      const unjudged = await commit([]);
      expect(await failureOf(checks.judge(project, unjudged))).toContain(
        `The checks at the remote did not judge the commit ${unjudged}`,
      );
    });

    it("fail, and refuse nothing, when a check was ended before it judged the work", async () => {
      const { checks, project, commit } = await make();
      const dropped = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "not-judged", name: "verify" },
      ]);
      const said = await failureOf(checks.judge(project, dropped));
      expect(said).toContain(`The checks at the remote did not judge the commit ${dropped}`);
      expect(said).toContain("verify");
    });

    it("name the check that refused the work, and not one that did not judge it", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "not-judged", name: "audit" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
    });

    it("fail the same when asked again about a commit that was not judged, and start nothing more over", async () => {
      const { checks, project, commit, startedOver } = await make();
      const dropped = await commit([{ kind: "not-judged", name: "verify" }]);
      const said = await failureOf(checks.judge(project, dropped));
      expect(said).toContain("did not judge");
      // Whatever the first question had run again, the second one finds it done and asks for no more.
      const before = await startedOver?.();
      expect(await failureOf(checks.judge(project, dropped))).toBe(said);
      expect(await startedOver?.()).toBe(before);
    });

    it("answer the same when asked again about the same commit, and start nothing over", async () => {
      const { checks, project, commit, startedOver } = await make();
      const done = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
      ]);
      const refused = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "lint" },
      ]);

      const passing = await checks.judge(project, done);
      expect(await checks.judge(project, done)).toEqual(passing);
      const refusing = await checks.judge(project, refused);
      expect(refusing.kind).toBe("failed");
      expect(await checks.judge(project, refused)).toEqual(refusing);
      if (startedOver) expect(await startedOver()).toBe(0);
    });

    it("refuse under the start of its name, and say the name whole, a check whose name no gate name holds", async () => {
      // The log of a stream holds no longer name: one that was written there could never be read again.
      const { checks, project, commit } = await make();
      const refused = await commit([{ kind: "refused", name: LONG_NAME, why: WHY }]);
      const endless = await commit([{ kind: "never-ends", name: LONG_NAME }]);
      for (const judged of [refused, endless]) {
        const { gate, detail } = refusalOf(await checks.judge(project, judged));
        expect(gate).toBe(LONG_NAME_GATE);
        expect(GateNameSchema.safeParse(gate).success).toBe(true);
        expect(detail).toContain(LONG_NAME);
      }
    });

    it("refuse by its name a check that does not end in time, among checks that ended well", async () => {
      const { checks, project, commit } = await make();
      const slow = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "never-ends", name: "verify" },
      ]);
      expect(refusalOf(await checks.judge(project, slow)).gate).toBe("verify");
    });
  });

  describe(`${name}, asked how the checks of a commit stand now`, () => {
    it("say passed when every check ended well", async () => {
      const { checks, project, commit } = await make();
      const done = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
      ]);
      expect(await checks.standing(project, done)).toEqual({ kind: "passed" });
    });

    it("say refused, with the first by name of the checks that refused the work and its one run", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "mutation", why: WHY },
      ]);
      expect(await checks.standing(project, refused)).toEqual({
        kind: "refused",
        check: "mutation",
        runs: 1,
      });
    });

    it("say unfinished while a check did not end, among checks that ended well", async () => {
      const { checks, project, commit } = await make();
      const slow = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "never-ends", name: "verify" },
      ]);
      expect(await checks.standing(project, slow)).toEqual({ kind: "unfinished" });
    });

    it("say none for a commit that no check was started for", async () => {
      const { checks, project, commit } = await make();
      expect(await checks.standing(project, await commit([]))).toEqual({ kind: "none" });
    });

    it("say unfinished, and neither passed nor refused, when a run did not judge the work", async () => {
      const { checks, project, commit } = await make();
      const dropped = await commit([
        { kind: "ended-well", name: "lint" },
        { kind: "not-judged", name: "verify" },
      ]);
      const refusedBefore = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "not-judged", name: "verify" },
      ]);
      expect(await checks.standing(project, dropped)).toEqual({ kind: "unfinished" });
      expect(await checks.standing(project, refusedBefore)).toEqual({ kind: "unfinished" });
    });

    it("say refused beside a check that never ends and one that was not judged", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "never-ends", name: "audit" },
        { kind: "not-judged", name: "lint" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      expect(await checks.standing(project, refused)).toEqual({ kind: "refused", check: "verify", runs: 1 });
    });

    it("count two refusing runs of one check, and no run that passed, did not judge or is of another check", async () => {
      const { checks, project, commit } = await make();
      const twice = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const amongOthers = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "verify" },
        { kind: "not-judged", name: "verify" },
        { kind: "refused", name: "zip", why: WHY },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const refusedTwice = { kind: "refused", check: "verify", runs: 2 };
      expect(await checks.standing(project, twice)).toEqual(refusedTwice);
      expect(await checks.standing(project, amongOthers)).toEqual(refusedTwice);
    });

    it("say passed, as a judgement does, when a check that refused the work was run again and ended well", async () => {
      const { checks, project, commit } = await make();
      const cured = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "lint" },
        { kind: "ended-well", name: "verify" },
      ]);
      expect(await checks.standing(project, cured)).toEqual({ kind: "passed" });
      expect(await checks.judge(project, cured)).toEqual({ kind: "passed" });
    });

    it("name a check whose name no gate name holds the way a judgement names it", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([{ kind: "refused", name: LONG_NAME, why: WHY }]);
      expect(await checks.standing(project, refused)).toEqual({
        kind: "refused",
        check: LONG_NAME_GATE,
        runs: 1,
      });
      expect(refusalOf(await checks.judge(project, refused)).gate).toBe(LONG_NAME_GATE);
    });

    it("answer the same when asked twice, whatever the answer, and start nothing over", async () => {
      const { checks, project, commit, startedOver } = await make();
      const commits = [
        await commit([{ kind: "ended-well", name: "verify" }]),
        await commit([{ kind: "refused", name: "verify", why: WHY }]),
        await commit([{ kind: "never-ends", name: "verify" }]),
        await commit([{ kind: "not-judged", name: "verify" }]),
        await commit([]),
      ];
      const standings = async () => {
        const said: CommitStanding[] = [];
        for (const each of commits) said.push(await checks.standing(project, each));
        return said;
      };
      const first = await standings();
      expect(first.map((each) => each.kind)).toEqual([
        "passed",
        "refused",
        "unfinished",
        "unfinished",
        "none",
      ]);
      expect(await standings()).toEqual(first);
      if (startedOver) expect(await startedOver()).toBe(0);
    });
  });
}

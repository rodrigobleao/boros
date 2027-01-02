import {
  GateNameSchema,
  LINE_THAT_OPENS_REFUSED_LINES,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeChecksWhoseReadingsFail } from "./checks-failed-readings-contract.ts";
import { describeJobsOfCommit } from "./checks-jobs-contract.ts";
import { describeLooksThatAreHeard } from "./checks-looks-contract.ts";
import { describeChecksThatPrintKeys } from "./checks-print-keys-contract.ts";
import { describeChecksStartedLate } from "./checks-started-late-contract.ts";
import { describeStuckJobs } from "./checks-stuck-jobs-contract.ts";
import { failureOf, type MakeChecks, refusalOf, WHY } from "./checks-under-test.ts";
import { describeChecksThatTellUnnoticedChanges } from "./checks-unnoticed-changes-contract.ts";

const WHY_OF_LATER_REFUSAL = "a flaw was found in a package";

/** The name of a job of a matrix, as a forge gives them: far longer than a gate name holds. */
const LONG_NAME = "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16) / ".padEnd(200, "x");

/** The gate name the long name is reported under, written out: worked out, it would be wrong with the sides. */
const LONG_NAME_GATE = "build / test (ubuntu-latest, node 22, pnpm 9, postgres [cut]";

/**
 * What all checks at a remote owe the application, whatever stands behind them. An adapter calls this
 * from its own tests, with a remote that needs no network.
 */
export function describeRemoteChecks(name: string, make: MakeChecks): void {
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

    it("wait for a check that still runs, though another refused the work, and name it when it refuses too and is first by name", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "refuses-later", name: "audit", why: WHY_OF_LATER_REFUSAL },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("audit");
      expect(detail).toContain(WHY_OF_LATER_REFUSAL);
    });

    it("give the end of what each check printed, when two refused the work", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "refused", name: "verify", why: WHY },
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "audit", why: WHY_OF_LATER_REFUSAL },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("audit");
      expect(detail.split("\n")[0]).toContain("The check audit ");
      expect(detail.indexOf(WHY_OF_LATER_REFUSAL)).toBeLessThan(detail.indexOf("\nThe check verify "));
      expect(detail.indexOf(WHY)).toBeGreaterThan(detail.indexOf("\nThe check verify "));
    });

    it.each([
      { place: "first", long: "audit", short: "verify" },
      { place: "last", long: "verify", short: "audit" },
    ])(
      "leave whole the end of a check that refused the work beside one that printed far more than the room and comes $place",
      async ({ long, short }) => {
        const { checks, project, commit } = await make();
        const whole = Array.from({ length: 20 }, (_, line) => `price.ts:${line + 1}: ${WHY}`).join("\n");
        const refused = await commit([
          {
            kind: "refused",
            name: long,
            why: `${"x".repeat(2 * MAX_REMOTE_REFUSAL_DETAIL_CHARS)}the last words`,
          },
          { kind: "refused", name: short, why: whole },
        ]);
        const { gate, detail } = refusalOf(await checks.judge(project, refused));
        expect(gate).toBe("audit");
        expect(detail).toContain(`\n${whole}`);
        expect(detail).toContain("xthe last words");
        expect(detail.length).toBeLessThanOrEqual(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
      },
    );

    it("name each check that refused the work when they are too many to give the end of what each printed", async () => {
      const { checks, project, commit } = await make();
      const names = Array.from({ length: 30 }, (_, index) => `check-${index + 10}`);
      const why = "x".repeat(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
      const refused = await commit(names.map((name) => ({ kind: "refused", name, why })));
      const { detail } = refusalOf(await checks.judge(project, refused));
      for (const name of names) expect(detail).toContain(name);
      expect(detail.split("\n").at(-1)).toMatch(
        /^These checks refused the work too: (check-\d\d, )+check-39\.$/,
      );
    });

    it("tell once a line that two checks list as refused by the mutation gate", async () => {
      const { checks, project, commit } = await make();
      const line = "price.ts:12 `round();` left out";
      const why = ["1 went unnoticed.", LINE_THAT_OPENS_REFUSED_LINES, line].join("\n");
      const refused = await commit([
        { kind: "refused", name: "mutation shard 1", why },
        { kind: "ended-well", name: "lint" },
        { kind: "refused", name: "mutation", why },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("mutation");
      expect(detail.split("\n")[0]).toContain("The check mutation ");
      expect(detail.split("\n").filter((told) => told.includes("price.ts:12"))).toEqual([line]);
      expect(detail).toContain("mutation shard 1");
      expect(detail).toContain("\n1 went unnoticed.");
    });

    it("refuse the work by the check that refused it, and name last the one that did not end in time", async () => {
      const { checks, project, commit } = await make();
      const refused = await commit([
        { kind: "never-ends", name: "audit" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const { gate, detail } = refusalOf(await checks.judge(project, refused));
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
      expect(detail.split("\n").at(-1)).toContain("audit");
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

    it("pass a trunk that stood on an earlier run, and name that run", async () => {
      const { checks, project, trunkThatStood, earlierRun } = await make();
      const stood = await trunkThatStood([{ kind: "ended-well", name: "lookup" }]);
      expect(await checks.judgeTrunk(project, stood)).toStrictEqual({ kind: "passed", standsOn: earlierRun });
    });

    it("pass a trunk whose checks ran, and name no earlier run", async () => {
      const { checks, project, trunkThatRan } = await make();
      const ran = await trunkThatRan([
        { kind: "ended-well", name: "lookup" },
        { kind: "ended-well", name: "verify" },
      ]);
      expect(await checks.judgeTrunk(project, ran)).toStrictEqual({ kind: "passed" });
    });

    it("refuse a trunk that stood on an earlier run, when a check of it refused", async () => {
      const { checks, project, trunkThatStood } = await make();
      const refused = await trunkThatStood([
        { kind: "ended-well", name: "lookup" },
        { kind: "refused", name: "verify", why: WHY },
      ]);
      const outcome = await checks.judgeTrunk(project, refused);
      const { gate, detail } = refusalOf(outcome);
      expect(gate).toBe("verify");
      expect(detail).toContain(WHY);
      expect(outcome).not.toHaveProperty("standsOn");
    });

    it("fail, and refuse nothing, for a trunk that no check was started for", async () => {
      const { checks, project, trunkThatRan } = await make();
      const unjudged = await trunkThatRan([]);
      expect(await failureOf(checks.judgeTrunk(project, unjudged))).toContain(
        `The checks at the remote did not judge the commit ${unjudged}`,
      );
    });

    it("answer the same when asked again about a trunk, and start nothing over", async () => {
      const { checks, project, trunkThatStood, trunkThatRan, startedOver } = await make();
      const passing = [{ kind: "ended-well", name: "verify" }] as const;
      const refusing = [{ kind: "refused", name: "verify", why: WHY }] as const;
      const trunks = [
        await trunkThatStood(passing),
        await trunkThatRan(passing),
        await trunkThatStood(refusing),
      ];
      const answers = [];
      for (const trunk of trunks) answers.push(await checks.judgeTrunk(project, trunk));
      expect(answers.map((answer) => answer.kind)).toEqual(["passed", "passed", "failed"]);
      for (const [index, trunk] of trunks.entries()) {
        expect(await checks.judgeTrunk(project, trunk)).toStrictEqual(answers[index]);
      }
      if (startedOver) expect(await startedOver()).toBe(0);
    });

    it("name no earlier run when asked about a candidate, whatever a trunk of the same commit stands on", async () => {
      const { checks, project, trunkThatStood } = await make();
      const stood = await trunkThatStood([{ kind: "ended-well", name: "lookup" }]);
      expect(await checks.judge(project, stood)).toStrictEqual({ kind: "passed" });
    });
  });

  describeChecksStartedLate(name, make);
  describeChecksWhoseReadingsFail(name, make);
  describeChecksThatPrintKeys(name, make);
  describeChecksThatTellUnnoticedChanges(name, make);
  describeJobsOfCommit(name, make);
  describeLooksThatAreHeard(name, make);
  describeStuckJobs(name, make);
}

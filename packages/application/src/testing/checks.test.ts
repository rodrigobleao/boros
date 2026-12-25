import { CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { FakeChecks } from "./checks.ts";
import { describeRemoteChecks } from "./checks-contract.ts";
import { TEST_PROJECT } from "./projects.ts";

const commitOf = (n: number) => CommitIdSchema.parse(n.toString(16).padStart(40, "0"));

describeRemoteChecks("the checks in memory", () => {
  const checks = new FakeChecks();
  let made = 0;
  return {
    checks,
    project: TEST_PROJECT,
    commit: (ran) => {
      made += 1;
      const commit = commitOf(made);
      checks.ran(commit, ran);
      return commit;
    },
  };
});

describe("the checks in memory", () => {
  it("say why they refused, naming the check first by name that refused or that never ends", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(2), [
      { kind: "never-ends", name: "audit" },
      { kind: "refused", name: "verify", why: "3 tests failed" },
      { kind: "refused", name: "mutation", why: "a line is not seen" },
    ]);
    checks.ran(commitOf(3), [
      { kind: "never-ends", name: "verify" },
      { kind: "ended-well", name: "lint" },
      { kind: "never-ends", name: "audit" },
    ]);

    expect(await checks.judge(TEST_PROJECT, commitOf(2))).toEqual({
      kind: "failed",
      gate: "mutation",
      detail: "The check mutation refused the work:\na line is not seen",
    });
    expect(await checks.judge(TEST_PROJECT, commitOf(3))).toEqual({
      kind: "failed",
      gate: "audit",
      detail: "The check audit never ended.",
    });
  });

  it("fail, in the words of the adapter, for a commit that nothing judged: no refusal comes of it", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(1), []);
    checks.ran(commitOf(2), [
      { kind: "not-judged", name: "verify" },
      { kind: "ended-well", name: "lint" },
    ]);
    checks.ran(commitOf(3), [
      { kind: "not-judged", name: "audit" },
      { kind: "never-ends", name: "verify" },
    ]);

    await expect(checks.judge(TEST_PROJECT, commitOf(1))).rejects.toThrow(
      `The checks at the remote did not judge the commit ${commitOf(1)}: no check was started for it.`,
    );
    await expect(checks.judge(TEST_PROJECT, commitOf(2))).rejects.toThrow(
      `The checks at the remote did not judge the commit ${commitOf(2)}: the check verify was ended before it judged the work.`,
    );
    // A check that is still awaited comes first, as at a forge, which is asked for no new run meanwhile.
    expect(await checks.judge(TEST_PROJECT, commitOf(3))).toMatchObject({ kind: "failed", gate: "verify" });
  });

  it("say what a test tells them of a commit they were not told the checks of, and write down every question", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(1), [{ kind: "refused", name: "verify", why: "3 tests failed" }]);
    checks.onChecks = () => ({ kind: "failed", gate: "lint", detail: "told" });

    expect(await checks.judge(TEST_PROJECT, commitOf(2))).toEqual({
      kind: "failed",
      gate: "lint",
      detail: "told",
    });
    expect(await checks.judge(TEST_PROJECT, commitOf(1))).toMatchObject({ gate: "verify" });
    expect(checks.judged).toEqual([commitOf(2), commitOf(1)]);
  });

  it("hold as many of the next questions as a test says, and answer them as they are by the time it lets them go", async () => {
    const checks = new FakeChecks();
    checks.holdNext(2);
    const answered: string[] = [];
    const ask = async (n: number) => {
      const { kind } = await checks.judge(TEST_PROJECT, commitOf(n));
      answered.push(`${n} ${kind}`);
    };
    const held = [ask(1), ask(2)];
    // Only the first two are held: this one is answered while they wait.
    await ask(3);
    expect(answered).toEqual(["3 passed"]);
    expect(checks.judged).toEqual([commitOf(1), commitOf(2), commitOf(3)]);

    checks.onChecks = () => ({ kind: "failed", gate: "verify", detail: "told late" });
    checks.letGo();
    await Promise.all(held);
    expect(answered).toEqual(["3 passed", "1 failed", "2 failed"]);
  });

  it("hold nothing more once a test let the questions go, however many it had said", async () => {
    const checks = new FakeChecks();
    checks.holdNext(2);
    const held = checks.judge(TEST_PROJECT, commitOf(1));
    checks.letGo();
    expect(await held).toEqual({ kind: "passed" });
    expect(await checks.judge(TEST_PROJECT, commitOf(2))).toEqual({ kind: "passed" });
  });

  it("say that a commit they were not told the checks of stands at none until it is judged, and then as that ended", async () => {
    const checks = new FakeChecks();
    checks.onChecks = (commit) => {
      if (commit === commitOf(3)) throw new Error("nothing judged it");
      return commit === commitOf(2)
        ? { kind: "failed", gate: "lint", detail: "a line too long" }
        : { kind: "passed" };
    };
    const commits = [commitOf(1), commitOf(2), commitOf(3)];
    const standings = () => Promise.all(commits.map((commit) => checks.standing(TEST_PROJECT, commit)));
    expect(await standings()).toEqual([{ kind: "none" }, { kind: "none" }, { kind: "none" }]);

    await checks.judge(TEST_PROJECT, commitOf(1));
    await checks.judge(TEST_PROJECT, commitOf(2));
    await expect(checks.judge(TEST_PROJECT, commitOf(3))).rejects.toThrow("nothing judged it");
    expect(await standings()).toEqual([
      { kind: "passed" },
      { kind: "refused", check: "lint", runs: 1 },
      { kind: "unfinished" },
    ]);
  });

  it("do not write down a question of how a commit stands among the ones that were judged", async () => {
    const checks = new FakeChecks();
    checks.ran(commitOf(1), [{ kind: "ended-well", name: "verify" }]);
    await checks.standing(TEST_PROJECT, commitOf(1));
    await checks.standing(TEST_PROJECT, commitOf(2));
    expect(checks.judged).toEqual([]);
  });
});

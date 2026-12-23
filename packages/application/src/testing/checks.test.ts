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
});

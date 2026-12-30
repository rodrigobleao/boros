import type { UnnoticedChanges } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ProjectConfig } from "../project/project.ts";
import type { RanCheck } from "./checks.ts";
import { type MakeChecks, WHY } from "./checks-under-test.ts";

const OPENING = "The mutation gate refused these lines of the change:";
const NAMED = { name: "mutation", command: ["make-them-again"], timeoutMs: 60_000 };

const refusing = (name: string, ...refused: readonly string[]): RanCheck => ({
  kind: "refused",
  name,
  why: ["The work is refused.", OPENING, ...refused, "[ELIFECYCLE] Command failed."].join("\n"),
});

const ONE_REFUSED = refusing("mutation shard 1", "src/price.ts:12 `round();` left out");

function nameWrongChanges(project: ProjectConfig): ProjectConfig {
  if (project.checks === undefined) throw new Error("The project names no checks.");
  return { ...project, checks: { ...project.checks, wrongChanges: NAMED } };
}

export function describeChecksThatTellUnnoticedChanges(name: string, make: MakeChecks): void {
  describe(`${name}, of a project that names the one that makes wrong changes`, () => {
    const judge = async (ran: readonly RanCheck[]) => {
      const { checks, project, commit } = await make();
      return checks.judge(nameWrongChanges(project), await commit(ran));
    };

    it("tell the refused lines of its shards and of the job that sums them up as one list", async () => {
      const second = ["src/price.ts:12 `sum < 0` with `<=` for `<`", "src/cart.ts:3 `add();` left out"];
      const outcome = await judge([
        { kind: "ended-well", name: "verify" },
        ONE_REFUSED,
        { kind: "ended-well", name: "mutation shard 2" },
        refusing("mutation shard 3", ...second),
        refusing("mutation", "src/price.ts:12 `round();` left out", "", OPENING, ...second),
      ]);
      const lines = [
        { path: "src/price.ts", line: 12, wrong: "`round();` left out; `sum < 0` with `<=` for `<`" },
        { path: "src/cart.ts", line: 3, wrong: "`add();` left out" },
      ];
      expect(outcome).toMatchObject({ gate: "mutation", unnoticedChanges: { kind: "lines", lines } });
    });

    it.each<[string, RanCheck]>([
      ["refused the work", { kind: "refused", name: "verify", why: WHY }],
      ["was dropped", { kind: "not-judged", name: "verify" }],
      ["never ended", { kind: "never-ends", name: "verify" }],
    ])("say that it was not alone when another check %s", async (_how, other) => {
      const alone: UnnoticedChanges = { kind: "not_alone" };
      expect(await judge([ONE_REFUSED, other])).toHaveProperty("unnoticedChanges", alone);
    });

    it.each<[string, RanCheck]>([
      ["left no list", { kind: "refused", name: "mutation", why: WHY }],
      ["never ended", { kind: "never-ends", name: "mutation" }],
    ])("say that the lines cannot be read when it %s", async (_how, only) => {
      const outcome = await judge([only, { kind: "ended-well", name: "verify" }]);
      expect(outcome).toHaveProperty("unnoticedChanges", { kind: "unreadable" });
    });

    it("say nothing of lines when it is not among those that refused the work", async () => {
      const passed: RanCheck = { kind: "ended-well", name: "mutation" };
      for (const other of [
        refusing("mutation-report", "src/price.ts:12 `round();` left out"),
        { kind: "never-ends", name: "verify" } as const,
      ])
        expect(await judge([passed, other])).not.toHaveProperty("unnoticedChanges");
    });

    it("say nothing of lines when the project does not name it", async () => {
      const { checks, project, commit } = await make();
      expect(await checks.judge(project, await commit([ONE_REFUSED]))).not.toHaveProperty("unnoticedChanges");
    });
  });
}

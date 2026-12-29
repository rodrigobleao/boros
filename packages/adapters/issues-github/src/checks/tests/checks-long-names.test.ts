import { GateNameSchema, MAX_GATE_NAME_CHARS } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, checksOf, run } from "../../testing/judging.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

/** The name of a job of a matrix, as long as the names of GitHub get: far more than a gate name holds. */
const LONG = "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16, shard 1 of 3) / ".padEnd(200, "x");

/** The start of that name with the mark of a cut, as long as a gate name may be. */
const CUT = "build / test (ubuntu-latest, node 22, pnpm 9, postgres [cut]";

describe("a check at GitHub whose name is longer than a gate name holds", () => {
  it("refuses the work under the start of its name, which the log of a stream holds, and says its name whole", async () => {
    const { checks, project } = checksOf(await stage.open(), [[run(LONG, "completed", "failure", 7)]]);

    const outcome = await checks.judge(project, COMMIT);

    expect(LONG).toHaveLength(200);
    expect(CUT).toHaveLength(MAX_GATE_NAME_CHARS);
    expect(outcome).toEqual({
      kind: "failed",
      gate: CUT,
      detail: `The check ${LONG} at the remote ended as failure. https://github.com/${REPOSITORY}/runs/7`,
    });
    expect(outcome.kind === "failed" && GateNameSchema.safeParse(outcome.gate).success).toBe(true);
  });

  it("is named the same way when it does not end in the time of the project", async () => {
    const { checks, project } = checksOf(await stage.open(), [[run(LONG, "in_progress")]]);

    expect(await checks.judge(project, COMMIT)).toEqual({
      kind: "failed",
      gate: CUT,
      detail: `The check ${LONG} at the remote did not end in 10 minutes.`,
    });
  });

  it("keeps its whole name when a gate name just holds it", async () => {
    const fits = LONG.slice(0, MAX_GATE_NAME_CHARS);
    const { checks, project } = checksOf(await stage.open(), [[run(fits, "completed", "failure", 7)]]);

    expect(await checks.judge(project, COMMIT)).toMatchObject({ gate: fits });
  });
});

import { describe, expect, it } from "vitest";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { stream } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { nameStepsThatWroteRefusedLines } from "../carry-out-gates.ts";

describe("the steps behind a refusal that could not be looked up", () => {
  it("are a trouble of something that ended, since that refusal is told once and is not looked up again", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ troubles });
    app.world.stepsThatWroteLines = () => Promise.reject(new Error("The disk is away."));
    const refusal = { kind: "failed", gate: "mutation", detail: "src/step-1.ts:1 is not tested" } as const;

    const told = await nameStepsThatWroteRefusedLines(
      app,
      TEST_PROJECT,
      stream,
      { judged: app.world.trunk, history: [] },
      refusal,
    );

    expect(told).toEqual(refusal);
    expect(Object.fromEntries(troubles.kindOfEachSubject)).toEqual({
      [`the steps behind a refusal of the stream ${stream}`]: "ended",
    });
  });
});

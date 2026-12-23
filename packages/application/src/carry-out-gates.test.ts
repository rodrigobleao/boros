import { EffectIdSchema, EffectSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { carryOutGates } from "./carry-out-gates.ts";
import type { MarkLeft, PendingEffect } from "./ports.ts";
import { TEST_PROJECT, testApplication } from "./testing/fakes.ts";
import { stream } from "./testing/requests.ts";

const gatesOf: PendingEffect = {
  id: EffectIdSchema.parse("gates-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind: "RunGates", ask: 4, purpose: "step" }),
};

/** A world where only the stream under test has marks left, so that the stream is what is asked about. */
function leaving(marks: MarkLeft[]) {
  const app = testApplication({});
  app.world.onMarksLeft = (asked) => (asked === stream ? marks : []);
  return app;
}

describe("the gates of a step whose replanted files still hold conflict marks", () => {
  it("refuse it at once and for certain, naming each file and line, and run no gate", async () => {
    const app = leaving([
      { path: "src/prices.ts", line: 3, text: "<<<<<<< HEAD" },
      { path: "README.md", line: 12, text: ">>>>>>> 1a2b3c" },
    ]);

    expect(await carryOutGates(app, TEST_PROJECT, gatesOf)).toEqual({
      type: "ReportGates",
      outcome: {
        kind: "failed",
        gate: "conflict-marks",
        certain: true,
        detail: [
          "These lines of the files that clashed with the trunk still start with a conflict mark of git:",
          "src/prices.ts, line 3: <<<<<<< HEAD",
          "README.md, line 12: >>>>>>> 1a2b3c",
          "A file may hold more of them than are listed. Settle the whole of each file, keeping what both versions meant, and leave no mark behind.",
        ].join("\n"),
      },
    });
    expect(app.world.rounds).toEqual([]);
  });

  it("refuse it for one line left", async () => {
    const app = leaving([{ path: "prices.txt", line: 1, text: "<<<<<<< HEAD" }]);
    const answer = await carryOutGates(app, TEST_PROJECT, gatesOf);

    expect(answer).toMatchObject({ outcome: { kind: "failed", gate: "conflict-marks" } });
    expect(app.world.rounds).toEqual([]);
  });

  it("run as usual when another stream is the one with marks left", async () => {
    const app = leaving([{ path: "prices.txt", line: 1, text: "<<<<<<< HEAD" }]);
    const other = { ...gatesOf, stream: StreamIdSchema.parse("stream-2") };
    await app.workspaces.prepare(TEST_PROJECT, other.stream);

    expect(await carryOutGates(app, TEST_PROJECT, other)).toEqual({
      type: "ReportGates",
      outcome: { kind: "passed" },
    });
    expect(app.world.rounds).toHaveLength(1);
  });
});

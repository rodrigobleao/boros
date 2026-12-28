import { PartOfRequestSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { handleCommand } from "../../log/handle-command.ts";
import { runUntilIdle } from "../../service/run.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { RECORDED_PROJECT } from "../../testing/record-logs.ts";
import { fromOwner, historyOf, oneStep, stream } from "../../testing/requests.ts";
import { recordTextOf } from "../change-text.ts";

const FACTS = ["ended by a signal, with exit code 134", "/home/ana/shop is gone"];
const INTENT = ["Make the tests run again.", "What was measured:", ...FACTS].join("\n");
const part = PartOfRequestSchema.parse({ original: "improve-tests", number: 2, count: 3 });

async function carryOutOwnPart(app: TestApplication, evidence?: string[]) {
  const meta = { ...fromOwner("own-part"), actor: { kind: "system" } as const };
  await app.store.transaction((tx) =>
    handleCommand(app, tx, meta, stream, {
      type: "PlanStream",
      intent: INTENT,
      plan: oneStep,
      evidence,
      part,
    }),
  );
  await runUntilIdle(app);
  const record = recordTextOf(RECORDED_PROJECT, stream, await historyOf(app, stream));
  return { notices: app.world.notices, record };
}

describe("a part of work that boros asked of itself", () => {
  it("sends none of the facts that the request rests on in its notice or in the record of its change", async () => {
    const { notices, record } = await carryOutOwnPart(testApplication({}), FACTS);
    const told = "Make the tests run again.\nWhat was measured:\n[kept in the log]\n[kept in the log]";
    expect(notices).toMatchObject([{ stream, ending: "merged", intent: told }]);
    expect(record.title).toBe("Make the tests run again.");
    expect(record.body).toContain(
      "What was asked:\n\n    Make the tests run again.\n    What was measured:\n    [kept in the log]\n    [kept in the log]\n\nboros asked for this by itself, from what it measured in the work of the project: 2 facts, which are in its log.\n",
    );
    for (const sent of [JSON.stringify(notices), record.title, record.body])
      for (const fact of FACTS) expect(sent).not.toContain(fact);
  });

  it("says its intent whole when it brought no facts", async () => {
    const { notices, record } = await carryOutOwnPart(testApplication({}));
    expect(notices).toMatchObject([{ intent: INTENT }]);
    expect(record.body).toContain("from what it measured in the work of the project: 0 facts");
  });
});

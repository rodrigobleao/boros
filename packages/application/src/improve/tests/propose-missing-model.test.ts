import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { NO_REPLAN_POLICY } from "../../testing/fakes.ts";
import { measured, NOTHING } from "../../testing/proposing.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { propose } from "../propose.ts";

const proposer = { runtime: "fake", model: "the-proposer" };

const POLICY = PolicySchema.parse({
  ...NO_REPLAN_POLICY,
  routes: { ...NO_REPLAN_POLICY.routes, propose: proposer },
});

const ABOUT = "the model the-proposer of the runtime fake";
const TOLD =
  "The model the-proposer of the runtime fake does not exist, or the account may not use it, and waiting does not bring it back. Put a model that the account may use in these places of the policy file, and start boros again: `routes.propose`.";

describe("a look at a project whose proposer has a model that does not exist", () => {
  it("tells the owner of the model once for each run that it started, and that it is over once one was answered", async () => {
    const looked = await measured({ perDay: 6, open: 4 }, [], POLICY);
    const troubles = new RecordedTroubles();
    const app = { ...looked.app, troubles };
    looked.app.world.onPropose = () => ({
      kind: "postponed",
      why: "It does not exist.",
      model: proposer.model,
      modelMissing: true,
    });
    await propose(app, looked.project);
    expect(looked.asked()).toHaveLength(1);
    expect(troubles.ofModels).toEqual([{ about: ABOUT, wrong: [TOLD] }]);

    looked.app.world.onPropose = () => ({ proposals: [] });
    expect(await propose(app, looked.project)).toEqual(NOTHING);
    expect(looked.asked()).toHaveLength(2);
    expect(troubles.ofModels).toEqual([
      { about: ABOUT, wrong: [TOLD] },
      { about: ABOUT, wrong: [] },
    ]);
  });
});

import { type Policy, PolicySchema, type Route } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { runRequest } from "../../testing/runtime-contract.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { startRunAndTellOpening } from "../ask-runtime.ts";

const gone = { runtime: "fake", model: "the-gone" };
const other = { runtime: "fake", model: "the-other" };
const elsewhere = { runtime: "codex", model: "the-gone" };
const ofNoModel = { runtime: "fake" };

const EVERY_PLACE = [
  "`routes.implement`",
  "`routes.implement.whileHeld`",
  "`routes.plan`",
  "`routes.plan.whileHeld`",
  "`routes.review`",
  "`routes.review.whileHeld`",
  "`routes.rescue`",
  "`routes.rescue.whileHeld`",
  "`routes.interview`",
  "`routes.interview.whileHeld`",
  "`routes.propose`",
  "`routes.propose.whileHeld`",
  "`routes.diagnose`",
  "`routes.diagnose.whileHeld`",
  "entry 1 of `routes.compete`",
  "`whileHeld` of entry 1 of `routes.compete`",
  "entry 2 of `routes.compete`",
  "`whileHeld` of entry 2 of `routes.compete`",
  "entry 3 of `routes.compete`",
  "`whileHeld` of entry 3 of `routes.compete`",
];

const policyOf = (routes: object): Policy => PolicySchema.parse({ ...TEST_POLICY, routes });

async function tellMissing(policy: Policy, route: Route) {
  const troubles = new RecordedTroubles();
  const app = testApplication({ policy, troubles });
  app.world.onRun = () => ({ kind: "postponed", why: "It does not exist.", modelMissing: true });
  await startRunAndTellOpening(app, runRequest({ path: "memory://stream-1", route }));
  return troubles;
}

describe("the trouble of a model that does not exist", () => {
  it("names every place of the policy file that uses the model, in the order of the file, and no other", async () => {
    const policy = policyOf({
      implement: { ...gone, effort: "high" },
      plan: other,
      review: { ...other, whileHeld: gone },
      rescue: { ...elsewhere, whileHeld: other },
      propose: ofNoModel,
      compete: [other, { ...gone, whileHeld: other }, { ...elsewhere, whileHeld: gone }],
    });
    const troubles = await tellMissing(policy, gone);

    expect(troubles.ofModels).toEqual([
      {
        about: "the model the-gone of the runtime fake",
        wrong: [
          "The model the-gone of the runtime fake does not exist, or the account may not use it, and waiting does not bring it back. Put a model that the account may use in these places of the policy file, and start boros again: `routes.implement`, `routes.review.whileHeld`, entry 2 of `routes.compete`, `whileHeld` of entry 3 of `routes.compete`.",
        ],
      },
    ]);
  });

  it("names them all, in less than the thousand characters of a trouble, when every place uses it", async () => {
    const model = "m".repeat(80);
    const long = { runtime: "fake", model, whileHeld: { runtime: "fake", model } };
    const [implement, plan, review, rescue, interview, propose, diagnose] = Array.from(
      { length: 7 },
      () => long,
    );
    const compete = [long, long, long];
    const policy = policyOf({ implement, plan, review, rescue, interview, propose, diagnose, compete });
    const troubles = await tellMissing(policy, { runtime: "fake", model });

    const [line = ""] = troubles.ofModels.flatMap(({ wrong }) => wrong);
    expect(line.endsWith(`: ${EVERY_PLACE.join(", ")}.`)).toBe(true);
    expect(line.length).toBeLessThan(1_000);
  });

  it("is the same whichever role met it, and one of its own for each runtime and model", async () => {
    const policy = policyOf({ implement: gone, review: elsewhere, plan: { ...gone, effort: "low" } });
    const [byWriter, byPlanner, ofCodex] = [
      await tellMissing(policy, gone),
      await tellMissing(policy, { ...gone, effort: "low" }),
      await tellMissing(policy, elsewhere),
    ];
    expect(byPlanner.ofModels).toEqual(byWriter.ofModels);
    expect(ofCodex.ofModels.map(({ about }) => about)).toEqual(["the model the-gone of the runtime codex"]);
  });

  it("names the places that name no model, when the route that was refused names none", async () => {
    const policy = policyOf({ implement: ofNoModel, review: { ...gone, whileHeld: ofNoModel } });
    const troubles = await tellMissing(policy, ofNoModel);

    expect(troubles.ofModels).toEqual([
      {
        about: "the model that the runtime fake uses for a route that names none",
        wrong: [
          "The model that the runtime fake uses for a route that names none does not exist, or the account may not use it, and waiting does not bring it back. Put a model that the account may use in these places of the policy file, and start boros again: `routes.implement`, `routes.review.whileHeld`.",
        ],
      },
    ]);
  });

  it("says that no place uses the model, when the policy file changed after the work was put off", async () => {
    const troubles = await tellMissing(policyOf({ implement: other }), gone);

    expect(troubles.ofModels.flatMap(({ wrong }) => wrong)).toEqual([
      "The model the-gone of the runtime fake does not exist, or the account may not use it, and waiting does not bring it back. No place of the policy file uses it now: the work that still asks for it was put off before that file changed.",
    ]);
  });

  it("is not a trouble of the runtime, which did open", async () => {
    const troubles = await tellMissing(policyOf({ implement: gone }), gone);
    expect(troubles.ofRuntimes).toEqual([{ about: "the runtime fake", wrong: [] }]);
    expect(troubles.told).toEqual([]);
  });
});

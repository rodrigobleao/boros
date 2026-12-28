import { PolicySchema } from "@boros/kernel";
import { type Evidence, evidenceOf } from "../improve/evidence.ts";
import { streamsOf } from "../service/front.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication } from "./fakes.ts";

/** What the tests of what boros measured share: a policy with every route, a finding, and the reading itself. */

/** A policy under which a change may be read by another model, and a step handed to the rescue. */
export const RESCUING = PolicySchema.parse({
  ...TEST_POLICY,
  routes: {
    ...TEST_POLICY.routes,
    review: { runtime: "other-family", model: "reader" },
    rescue: { runtime: "fake", model: "strongest" },
  },
  // What is measured here is a stream that is parked after its attempts and its rescue.
  replan: { times: 0 },
});

export const finding = (path: string, problem: string) => ({
  path,
  problem,
  evidence: "The test of it fails.",
});

/** What boros measured in the work of the project of the tests, as its log tells it now. */
export async function measured(app: TestApplication): Promise<Evidence> {
  const histories = (await streamsOf(app, TEST_PROJECT)).map((reading) => reading.history);
  return evidenceOf(TEST_PROJECT.id, histories, app.clock.now());
}

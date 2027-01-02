import { PlanSchema, PolicySchema, type StreamEvent } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "./fakes.ts";
import { historyOf, oneStep, plan, stream, tell, twoSteps } from "./requests.ts";

/** What the tests of the record of a change share: projects that ask for one, and logs to make it from. */

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };

/** The shop, kept at a remote and asking for a record of each change at its forge. */
export const RECORDED_PROJECT = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote,
  pullRequests: { repository: "acme/shop" },
});

/** The same shop, with checks at its remote as well. */
export const CHECKED_PROJECT = ProjectConfigSchema.parse({
  ...RECORDED_PROJECT,
  checks: { repository: "acme/shop" },
});

/** A policy under which another model reads the changes that the usual rules send to a review. */
export const REVIEWED_POLICY = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

/** A change to what the project depends on, which the usual policy sends to a review. */
export const riskyChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });

/** What a reviewer found, in words that a record must never repeat. */
export const FINDING = {
  path: "src/model.ts",
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

/** The log of a stream of two steps that reached the trunk with nothing in its way. */
export async function plainLog(): Promise<readonly StoredEvent[]> {
  const app = testApplication({});
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  return historyOf(app, stream);
}

/** The same log, with what was asked and the steps said otherwise. */
export function asking(
  history: readonly StoredEvent[],
  intent: string,
  titles?: readonly string[],
): StoredEvent[] {
  return history.map((event) => {
    if (event.body.type !== "StreamPlanned") return event;
    const steps = titles?.map((title) => ({ title, instructions: "Do it." }));
    return {
      ...event,
      body: { ...event.body, intent, plan: steps ? PlanSchema.parse(steps) : event.body.plan },
    };
  });
}

/** The same log, with other events after the ones it has. Only what an event says is read of it. */
export function followedBy(history: readonly StoredEvent[], ...bodies: StreamEvent[]): StoredEvent[] {
  const [first] = history;
  if (!first) throw new Error("The log is empty.");
  return [...history, ...bodies.map((body) => ({ meta: first.meta, body }))];
}

/**
 * The log of a stream whose change holds a secret, which its owner let in, and which the trunk then
 * refused once because other work changed the same lines first: it was repaired, read again and
 * taken in under the word of the owner, who was not asked again.
 */
export async function heldAfterAClash(): Promise<readonly StoredEvent[]> {
  const app = testApplication({ policy: REVIEWED_POLICY });
  app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  let offered = 0;
  app.world.onIntegrate = () => (offered++ === 0 ? { kind: "conflict" } : undefined);
  await tell(app, stream, { type: "AuthorizeStream" });
  await runUntilIdle(app);
  return historyOf(app, stream);
}

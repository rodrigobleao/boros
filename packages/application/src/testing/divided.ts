import {
  ActorIdSchema,
  type Plan,
  PlanSchema,
  type Policy,
  PolicySchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import type { Application, WorkStore, WorkTransaction } from "../ports.ts";
import { type Asker, askForWork, WorkRequestSchema } from "../service/front.ts";
import { runUntilIdle } from "../service/run.ts";
import type { TestApplication } from "./fakes.ts";
import type { MemoryStore } from "./memory-store.ts";
import { TEST_POLICY, TEST_PROJECT } from "./projects.ts";
import { historyOf, oneStep, statusOf, until } from "./requests.ts";

export const shop: StreamId = StreamIdSchema.parse("shop");
export const [firstPart, secondPart, thirdPart] = [
  StreamIdSchema.parse("shop-1"),
  StreamIdSchema.parse("shop-2"),
  StreamIdSchema.parse("shop-3"),
];

export const threeSteps: Plan = PlanSchema.parse([
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books." },
  { title: "Add the page", instructions: "Show the books." },
]);
export const firstTwoSteps: Plan = threeSteps.slice(0, 2);
export const fiveSteps: Plan = PlanSchema.parse([
  ...threeSteps,
  { title: "Add the search", instructions: "Find a book by its title." },
  { title: "Add the basket", instructions: "Keep the books to buy." },
]);

export const INTENT = "Sell books in the shop. Refs #7.";
export const ASSUMPTIONS = ["Prices are in cents."];

export const ana: Asker = {
  project: TEST_PROJECT,
  actor: { kind: "person", id: ActorIdSchema.parse("ana") },
};

export function carryingAtMost(maxStepsPerStream: number | undefined, policy: Policy = TEST_POLICY): Policy {
  return PolicySchema.parse({ ...policy, maxStepsPerStream });
}

export async function ask(app: Application, stream: StreamId, more: object = {}) {
  const request = WorkRequestSchema.parse({ intent: INTENT, stream, ...more });
  return (await askForWork(app, ana, request)).result;
}

export async function askOneStepAfter(app: Application, stream: StreamId, after: StreamId[]): Promise<void> {
  const { kind } = await ask(app, stream, { steps: oneStep, after });
  if (kind !== "accepted") throw new Error(`The stream ${stream} was not opened: ${kind}.`);
}

export function answerPlanning(app: TestApplication, steps: Plan = threeSteps): void {
  app.world.onPlan = () => ({ steps, assumptions: ASSUMPTIONS });
}

export async function bodiesOf(app: TestApplication, stream: StreamId) {
  return (await historyOf(app, stream)).map(({ body }) => body);
}

export function streamsIn(app: Pick<Application, "store">): Promise<StreamId[]> {
  return app.store.transaction((tx) => tx.streams());
}

export function recordedIn(store: MemoryStore): string[] {
  return store.allEvents().map(({ meta, body }) => `${meta.stream} ${body.type}`);
}

export function storeWithTransactions(
  store: WorkStore,
  change: (tx: WorkTransaction) => WorkTransaction,
): WorkStore {
  return { close: () => {}, transaction: (work) => store.transaction((tx) => work(change(tx))) };
}

export async function workUntilFirstPartRuns(app: TestApplication): Promise<{ finish(): Promise<unknown> }> {
  const held = Promise.withResolvers<void>();
  app.world.onRun = async () => {
    await held.promise;
    return { kind: "succeeded", summary: "done" };
  };
  answerPlanning(app);
  await ask(app, shop);
  const work = runUntilIdle(app);
  await until(async () => (await statusOf(app, firstPart)).status === "running");
  return {
    finish: () => {
      held.resolve();
      return work;
    },
  };
}

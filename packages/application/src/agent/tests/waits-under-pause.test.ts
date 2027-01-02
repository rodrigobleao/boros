import { describe, expect, it } from "vitest";
import { readIdsOfPauses } from "../../orders/pauses-of-project.ts";
import type { Application, GateRequest } from "../../ports.ts";
import { originOfProject } from "../../project/origin-of-project.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { pauseOn, StoreAskedBeforeTransaction } from "../../testing/pauses-given.ts";
import { runRequest } from "../../testing/runtime-contract.ts";
import { WaitGivenUp } from "../closing.ts";
import { giveUpLongWaitsOnPause, giveUpReadingsOnPause, watchForPause } from "../waits-under-pause.ts";

const origin = originOfProject(TEST_PROJECT);
const session = runRequest({ path: "memory://stream-1" });
const gatesAsked: GateRequest = {
  ref: session.run,
  workspace: session.workspace,
  repository: "/repositories/shop.git",
  gates: [],
  environment: {},
};

const STARTS: { readonly what: string; readonly start: (app: Application) => Promise<unknown> }[] = [
  { what: "a round of gates", start: ({ gates }) => gates.runRound(gatesAsked) },
  { what: "a look at a failed gate", start: ({ gates }) => gates.evidenceOfFailedGate(gatesAsked) },
];

describe("work whose answer is taken under a pause", () => {
  it.each(STARTS)("is refused $what, and is told that the pause is why", async ({ start }) => {
    const app = testApplication({});
    await pauseOn(app, ON_SHOP);
    const known = await app.store.transaction((tx) => readIdsOfPauses(tx, origin));
    const waiting = giveUpLongWaitsOnPause(
      app,
      watchForPause({ origin, known }, async () => false),
    );
    await expect(start(waiting)).rejects.toThrow(
      /^An order to pause stands, so nothing is started for it\.$/,
    );
    expect(app.world.rounds).toEqual([]);
  });
});

describe("a reading, whose answer is not taken under a pause", () => {
  const TRANSACTION_RIGHT_BEFORE_THE_START = 3;

  it("gives its wait up when the pause comes right before its session, and tells no refusal", async () => {
    const app = testApplication({});
    const store = new StoreAskedBeforeTransaction(app.store, TRANSACTION_RIGHT_BEFORE_THE_START, () =>
      pauseOn(app, ON_SHOP),
    );
    const runtime = await giveUpReadingsOnPause({ ...app, store }, origin);
    await expect(runtime.start(session)).rejects.toBeInstanceOf(WaitGivenUp);
    expect(app.world.requests).toEqual([]);
  });
});

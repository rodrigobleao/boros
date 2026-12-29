import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { dispatch } from "../dispatch.ts";
import { startReadyStreams } from "../run.ts";

describe("an effect that is carried out twice at once", () => {
  it("has its second answer taken for no answer to what the stream asked after the first", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 1 } });
    const app = testApplication({ policy });
    const readPending = () => app.store.transaction((tx) => tx.pendingEffects());
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    const [run] = await readPending();
    if (run) await dispatch(app, run);

    const bothBegan = Promise.withResolvers<void>();
    let began = 0;
    app.world.onGates = async () => {
      if (++began === 2) bothBegan.resolve();
      await bothBegan.promise;
      return { kind: "failed", gate: "tests", detail: "1 failed" };
    };
    const [round] = await readPending();
    if (round?.effect.kind !== "RunGates") throw new Error("The stream did not ask for its gates.");
    await Promise.all([dispatch(app, round), dispatch(app, round)]);

    expect(began).toBe(2);
    const events = (await historyOf(app, stream)).map(({ body }) => body.type);
    expect(events.filter((type) => type === "GatesAskedAgain" || type === "GatesFailed")).toEqual([
      "GatesAskedAgain",
    ]);
    expect(await readPending()).toMatchObject([{ effect: { kind: "RunGates", ask: round.effect.ask + 1 } }]);
  });
});

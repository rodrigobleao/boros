import { describe, expect, it } from "vitest";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, statusOf, stream, tell, until } from "../../testing/requests.ts";
import { dispatch } from "../dispatch.ts";
import { runUntilIdle, startReadyStreams } from "../run.ts";

const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
const resume = { type: "ResumeStream" } as const;
const refusedAsTooLate = {
  kind: "rejected",
  rejection: { reason: "too_late", status: "integrating" },
};

const pendingOf = (app: TestApplication) => app.store.transaction((tx) => tx.pendingEffects());

async function askedToEnterTheTrunk() {
  const app = testApplication({});
  await plan(app, stream, oneStep);
  await startReadyStreams(app);
  for (const kind of ["ExecuteRun", "RunGates", "SealStep", "AssessChange"]) {
    const [next] = await pendingOf(app);
    expect(next?.effect.kind).toBe(kind);
    if (next) await dispatch(app, next);
  }
  const [integration] = await pendingOf(app);
  if (integration?.effect.kind !== "Integrate") throw new Error("The trunk was not asked.");
  return { app, integration };
}

describe("a cancel of a stream whose trunk was asked", () => {
  it("is refused while the stream enters the trunk, and the trunk then takes it", async () => {
    const { app, integration } = await askedToEnterTheTrunk();
    const integrationEnds = Promise.withResolvers<void>();
    const integrate = app.world.integrate.bind(app.world);
    const ordered: string[] = [];
    app.world.integrate = async (...order) => {
      ordered.push(order[1]);
      await integrationEnds.promise;
      return integrate(...order);
    };
    const entering = dispatch(app, integration);
    await until(() => ordered.length === 1);

    expect(await tell(app, stream, cancel)).toMatchObject(refusedAsTooLate);
    expect(await pendingOf(app)).toMatchObject([{ effect: { kind: "Integrate" } }]);
    expect(app.world.stopped).toEqual([]);
    integrationEnds.resolve();
    await entering;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is refused while an integration that failed waits for its next try, since the trunk may hold the stream", async () => {
    const { app, integration } = await askedToEnterTheTrunk();
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await dispatch(app, integration);
    expect(await tell(app, stream, cancel)).toMatchObject(refusedAsTooLate);
  });

  it("is refused when the store does not tell that the integration has not begun", async () => {
    const { app, integration } = await askedToEnterTheTrunk();
    await app.store.transaction((tx) => tx.completeEffect(integration.id));
    expect(await tell(app, stream, cancel)).toMatchObject(refusedAsTooLate);
  });

  it("parks the stream when its integration has not begun, which is then never carried out until the stream is taken up again", async () => {
    const { app, integration } = await askedToEnterTheTrunk();
    expect(await tell(app, stream, cancel)).toMatchObject({ kind: "accepted" });
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "cancelled",
      detail: "The feature was dropped.",
    });
    await dispatch(app, integration);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("parked");
    expect(app.world.log).not.toContain("merge stream-1");

    await tell(app, stream, resume);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

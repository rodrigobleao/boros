import type { StreamId } from "@boros/kernel";
import type { RunEnding, RunRequest } from "../agent/run-contract.ts";
import type { CommandResult } from "../log/handle-command.ts";
import type { Application, PendingEffect, UnderWay } from "../ports.ts";
import { endSessionForItsPlace } from "../service/give-place.ts";
import { runUntilIdle } from "../service/run.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { fromOwner, historyOf, oneStep, plan, stream, until } from "./requests.ts";
import type { FakeWorld } from "./world.ts";

export const HALF_DONE = "src/half-done.ts";

export const DONE_BY_ITSELF = {
  kind: "answered",
  answer: { status: "done", summary: "done" },
} as const satisfies RunEnding;

export type FirstSession = {
  readonly isAtWork: () => Promise<boolean>;
  readonly endByItself: (ending: RunEnding) => void;
  readonly mostAtOnce: () => number;
};

export function holdFirstSession(world: FakeWorld, purpose: RunRequest["purpose"]): FirstSession {
  const { promise: ended, resolve: endByItself } = Promise.withResolvers<RunEnding>();
  let first: RunRequest | undefined;
  let most = 0;
  const countSessionsAtWork = async () => {
    most = Math.max(most, (await world.list()).filter(({ kind }) => kind === "run").length);
  };
  world.onSession = (request) => {
    void countSessionsAtWork();
    if (request.purpose !== purpose || first !== undefined) return undefined;
    first = request;
    if (purpose === "implement") world.memory.write(request.workspace.path, HALF_DONE, "half\n");
    return ended;
  };
  const isAtWork = async () =>
    (await world.list()).some(({ kind, ref }) => kind === "run" && ref.id === first?.run.id);
  return { isAtWork, endByItself, mostAtOnce: () => most };
}

export function givePlace(app: Application, id: StreamId = stream): Promise<CommandResult> {
  return endSessionForItsPlace(app, fromOwner(app.ids.next()), id);
}

export function withStop<App extends Application>(app: App, stop: UnderWay["stop"]): App {
  const { list, listRunsUnderWayOfStream, endForNow, wasEndedForNow } = app.underWay;
  const { endProcessesLeftByEndedWork, processesEndedAfterWork } = app.underWay;
  const underWay: UnderWay = {
    stop,
    list,
    listRunsUnderWayOfStream,
    endForNow,
    wasEndedForNow,
    endProcessesLeftByEndedWork,
    processesEndedAfterWork,
  };
  return { ...app, underWay };
}

export async function runAtWork(app = testApplication({})) {
  const session = holdFirstSession(app.world, "implement");
  await plan(app, stream, oneStep);
  const working = runUntilIdle(app);
  await until(session.isAtWork);
  const [run] = app.world.requests;
  if (run === undefined) throw new Error("No run was asked for.");
  const work = [
    { kind: "gates", ref: { stream, id: `${run.run.id}-setup` } },
    { kind: "run", ref: run.run },
  ];
  return { app, session, working, run, work };
}

export function pendingOf(app: TestApplication): Promise<PendingEffect[]> {
  return app.store.transaction((tx) => tx.pendingEffects());
}

export async function placeGivenIn(app: TestApplication, id: StreamId = stream) {
  return (await historyOf(app, id)).map(({ body }) => body).find(({ type }) => type === "PlaceGiven");
}

export async function typesOf(app: TestApplication, id: StreamId = stream): Promise<string[]> {
  return (await historyOf(app, id)).map(({ body }) => body.type);
}

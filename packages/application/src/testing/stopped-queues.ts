import { type GateOutcome, InstantSchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { expect } from "vitest";
import { workOf } from "../agent/work.ts";
import { handleCommand } from "../log/handle-command.ts";
import type { Application } from "../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { type QueueStop, QueueStopSchema } from "../queue/queue-stop.ts";
import { runUntilIdle, startReadyStreams } from "../service/run.ts";
import type { HandClock } from "./clocks.ts";
import type { TestApplication } from "./fakes.ts";
import { directoryOf, TEST_PROJECT } from "./projects.ts";
import { fromOwner, historyOf, oneStep, plan, statusOf, stream } from "./requests.ts";

export const BLOG = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
export const ofBlog = StreamIdSchema.parse("stream-of-the-blog");
export const RUN_OF_BLOG = "run stream-of-the-blog step 0 attempt 1";

export function withBlogBesideShop<App extends TestApplication>(app: App, shop = TEST_PROJECT): App {
  return { ...app, projects: directoryOf(shop, BLOG) };
}

export const BOROS = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "boros", selfUpdate: true });

export function withBorosBesideOthers<App extends TestApplication>(app: App, shop = TEST_PROJECT): App {
  return { ...app, projects: directoryOf(shop, BLOG, BOROS) };
}

export function listStreamsOf({ store }: WithStore, { organization, id }: ProjectConfig) {
  return store.transaction((tx) => tx.streamsOf({ organization, project: id }));
}

export function planInProject(app: TestApplication, project: ProjectConfig, id: StreamId) {
  const meta = fromOwner(`plan-${id}`, project.id);
  const command = { type: "PlanStream", intent: "Write about books", plan: oneStep } as const;
  return app.store.transaction((tx) => handleCommand(app, tx, meta, id, command));
}

export function planInBlog(app: TestApplication) {
  return planInProject(app, BLOG, ofBlog);
}

type ChosenFieldsOfStop = Partial<Pick<QueueStop, "gate" | "firstLines" | "since" | "ownerToldAt">> & {
  readonly id?: string;
};

function standingStopOf({ organization, id }: ProjectConfig, chosen: ChosenFieldsOfStop = {}): QueueStop {
  return QueueStopSchema.parse({
    id: `stop-of-${id}`,
    organization,
    project: id,
    gate: "install",
    firstLines: "It ended with code 134.\nAborted",
    streams: ["sell-books", "sell-maps"],
    since: 5,
    ownerToldAt: 5,
    ...chosen,
  });
}

type WithStore = Pick<Application, "store">;

export function stopQueue(
  { store }: WithStore,
  project = TEST_PROJECT,
  chosen: ChosenFieldsOfStop = {},
): Promise<void> {
  return store.transaction((tx) => tx.recordQueueStop(standingStopOf(project, chosen)));
}

export function endStopOfQueue({ store }: WithStore, project = TEST_PROJECT): Promise<void> {
  return store.transaction(async (tx) => {
    const ended = { at: InstantSchema.parse(9), cursor: await tx.lastCursor(), resumed: [] };
    await tx.replaceQueueStop({ ...standingStopOf(project), ended });
  });
}

export function readStopsOf({ store }: WithStore, project = TEST_PROJECT): Promise<QueueStop[]> {
  const origin = { organization: project.organization, project: project.id };
  return store.transaction((tx) => tx.queueStopsOf(origin));
}

export async function readWhatIsKeptOf(app: TestApplication, streams: readonly StreamId[]) {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  const histories = await Promise.all(streams.map((stream) => historyOf(app, stream)));
  return { histories, pending: pending.filter(({ stream }) => streams.includes(stream)) };
}

export async function leaveRunAskedByDeadProcess(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await startReadyStreams(app);
}

export const ABORTED = { kind: "ended_by_signal", exitCode: 134, printed: "Aborted" } as const;

export const CAUSE_ABORTED = {
  gate: "tests",
  firstLines: "ended by a signal, with exit code 134\nAborted",
};

export function abortGatesOf(app: TestApplication, isAborted: (stream: StreamId) => boolean): void {
  app.world.onGate = (_gate, _seen, { workspace }) =>
    isAborted(workspace.stream) ? ABORTED : { kind: "passed" };
}

export function holdRoundsOfStreams(app: TestApplication) {
  const rounds = new Map<StreamId, (ended: GateOutcome) => void>();
  app.world.onGates = ({ workspace }) => {
    const { promise, resolve } = Promise.withResolvers<GateOutcome>();
    rounds.set(workspace.stream, resolve);
    return promise;
  };
  const { gate, firstLines: detail } = CAUSE_ABORTED;
  const abortRoundOf = (id: StreamId) => rounds.get(id)?.({ kind: "could_not_run", gate, detail });
  return { rounds, abortRoundOf };
}

export async function parkByCause(app: TestApplication, streams: readonly StreamId[]): Promise<void> {
  abortGatesOf(app, () => true);
  for (const id of streams) await plan(app, id, oneStep);
  await runUntilIdle(app);
  for (const id of streams)
    expect(await statusOf(app, id)).toMatchObject({ status: "parked", reason: "could_not_run" });
}

export function stopQueueByCause(app: TestApplication, id = "stop-1", cause = CAUSE_ABORTED): Promise<void> {
  return stopQueue(app, undefined, { ...cause, id, since: app.clock.now() });
}

export async function leaveGatesOfBlogOutside(app: TestApplication, clock: HandClock): Promise<void> {
  await planInBlog(app);
  app.world.onGates = () => {
    throw new Error("The process that waited for the gates died.");
  };
  await runUntilIdle(app);
  app.world.onGates = () => ({ kind: "passed" });
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  app.world.left = pending.flatMap(workOf);
  for (const { retryAt } of pending) clock.advance((retryAt ?? clock.now()) - clock.now());
}

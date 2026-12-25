import { type DefectsReport, type Effect, PolicySchema, type StreamId } from "@boros/kernel";
import { dispatch } from "../dispatch.ts";
import type { PendingEffect, StoredEvent } from "../ports.ts";
import { ProjectConfigSchema } from "../project.ts";
import { startReadyStreams } from "../run.ts";
import { type FakeWorld, TEST_POLICY, TEST_PROJECT, type TestApplication } from "./fakes.ts";

export const FIRST_REVIEWER = { runtime: "other-family", model: "reader" };
export const SECOND_READER = { runtime: "third-family", model: "reader" };

export const READ_AGAIN_POLICY = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: FIRST_REVIEWER },
  secondReading: { tiers: ["T2"], route: SECOND_READER },
});

export const changeOfNamedTier = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });

export function secondReadingsAskedOf(app: Pick<TestApplication, "world">) {
  return app.world.requests.filter(({ route }) => route.runtime === SECOND_READER.runtime);
}

export function secondVerdictsIn(history: readonly StoredEvent[]) {
  return history.flatMap(({ body }) => (body.type === "SecondReadingRecorded" ? [body.verdict] : []));
}

export const DEFECT = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

export const PROJECT_WITH_ISSUES = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["the-credentials"] },
  issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
});

export function findDefectsIn(world: FakeWorld, ...streams: readonly StreamId[]): void {
  world.onReview = ({ route, workspace }) =>
    route.runtime === SECOND_READER.runtime && streams.includes(workspace.stream)
      ? { verdict: "reject", findings: [DEFECT] }
      : { verdict: "approve", findings: [] };
}

export function reportsOfDefectsIn(history: readonly StoredEvent[]): DefectsReport[] {
  return history.flatMap(({ body }) => (body.type === "DefectsReported" ? [body.report] : []));
}

export async function workUntilAsked(
  app: TestApplication,
  stream: StreamId,
  kind: Effect["kind"],
): Promise<PendingEffect> {
  for (;;) {
    await startReadyStreams(app);
    const pending = await app.store.transaction((tx) => tx.pendingEffects());
    const ofStream = pending.filter((each) => each.stream === stream);
    const asked = ofStream.find(({ effect }) => effect.kind === kind);
    if (asked) return asked;
    if (ofStream.length === 0) throw new Error(`Nothing is asked for the stream ${stream}.`);
    for (const each of ofStream) await dispatch(app, each);
  }
}

export function workUntilReadingIsAsked(app: TestApplication, stream: StreamId): Promise<PendingEffect> {
  return workUntilAsked(app, stream, "ReadMergedChange");
}

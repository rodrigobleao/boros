import { type CommitId, type GateOutcome, type StreamId, StreamIdSchema } from "@boros/kernel";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { PROJECT_WITH_ENTRY_GATE } from "./entry-gates.ts";
import { kindsInLogOf } from "./entry-line.ts";
import { TEST_PROJECT, type TestApplication } from "./fakes.ts";
import type { FakeGate } from "./gate-rounds.ts";
import { letStreamsEnterTogether, type ShopWithTrunkHeld } from "./put-in-batch.ts";

export const fourth = StreamIdSchema.parse("stream-4");

const { setup, gates, environment } = PROJECT_WITH_ENTRY_GATE;
export const PROJECT_WITH_UNHELD_GATE_ALONE: ProjectConfig = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup,
  gates,
  environment,
});

export function holdsWorkOf({ world }: TestApplication, commit: CommitId, stream: StreamId): boolean {
  return world.memory.repository.filesOf(commit).has(`src/${stream}.ts`);
}

export type AskedOfBatch = { readonly asked: "remote" | "unheld gates"; readonly holds: readonly StreamId[] };

export type JudgedShop = ShopWithTrunkHeld & {
  readonly judgements: AskedOfBatch[];
  readonly judgedBefore: number;
};

type AnswersOfBatch = {
  readonly remote?: (holds: readonly StreamId[]) => GateOutcome;
  readonly unheld?: (holds: readonly StreamId[]) => FakeGate;
};

export async function letBatchBeJudged(
  streams: readonly StreamId[],
  asked: Omit<NonNullable<Parameters<typeof letStreamsEnterTogether>[0]>, "streams"> = {},
  { remote = () => ({ kind: "passed" }), unheld = () => ({ kind: "passed" }) }: AnswersOfBatch = {},
): Promise<JudgedShop> {
  const shop = await letStreamsEnterTogether({ project: PROJECT_WITH_ENTRY_GATE, ...asked, streams });
  const { app, checks } = shop;
  const { world } = app;
  const judgements: AskedOfBatch[] = [];
  checks.onChecks = (commit) => {
    const holds = streams.filter((stream) => holdsWorkOf(app, commit, stream));
    judgements.push({ asked: "remote", holds });
    return remote(holds);
  };
  world.onGate = ({ name }, _seen, { workspace }) => {
    if (name !== "sandbox") return { kind: "passed" };
    const files = world.memory.filesIn(workspace.path);
    const holds = streams.filter((stream) => files?.has(`src/${stream}.ts`));
    judgements.push({ asked: "unheld gates", holds });
    return unheld(holds);
  };
  return { ...shop, judgements, judgedBefore: checks.judged.length };
}

export async function readKindsOfEach(
  app: TestApplication,
  streams: readonly StreamId[],
): Promise<Record<StreamId, string[]>> {
  const kinds = streams.map(async (stream) => [stream, await kindsInLogOf(app, stream)] as const);
  return Object.fromEntries(await Promise.all(kinds));
}

export function landBeforeReadingOfTrunk({ world }: TestApplication, reading: number): void {
  const { trunkHead } = world;
  let readings = 0;
  world.trunkHead = async () => {
    readings += 1;
    if (readings === reading) world.memory.repository.land("notes.txt", "from elsewhere\n");
    return trunkHead();
  };
}

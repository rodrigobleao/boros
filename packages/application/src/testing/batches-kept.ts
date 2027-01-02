import {
  EffectIdSchema,
  type EntryBatch,
  type KnownOfEntryBatch,
  KnownOfEntryBatchSchema,
  type StreamId,
} from "@boros/kernel";
import type { ProjectConfig } from "../project/project.ts";
import type { TestApplication } from "./fakes.ts";
import { FakeWorld, TEST_PROJECT } from "./fakes.ts";

const COMMIT_THAT_NO_TEST_READS = FakeWorld.commit(99);

export type BatchByHand = {
  readonly stage?: EntryBatch["stage"];
  readonly standing?: readonly StreamId[];
  readonly left?: readonly StreamId[];
  readonly putOnAnother?: readonly StreamId[];
  readonly alone?: readonly StreamId[];
  readonly nextMayHave?: number;
};

export function knownByHand(batch: BatchByHand): KnownOfEntryBatch {
  const { stage = "gathering", standing = [], left = [], putOnAnother = [], alone = [] } = batch;
  return KnownOfEntryBatchSchema.parse({
    alone,
    ...(batch.nextMayHave === undefined ? {} : { nextMayHave: batch.nextMayHave }),
    batch: {
      stage,
      standing: standing.map((stream) => ({ stream, head: COMMIT_THAT_NO_TEST_READS })),
      left,
      putOnAnother,
    },
  });
}

const originOf = ({ organization, id }: ProjectConfig) => ({ organization, project: id });

export function keepKnown(
  { store }: Pick<TestApplication, "store">,
  known: KnownOfEntryBatch,
  project = TEST_PROJECT,
): Promise<void> {
  return store.transaction((tx) => tx.keepKnownOfEntryBatch(originOf(project), known));
}

export function keepByHand(
  app: Pick<TestApplication, "store">,
  batch: BatchByHand,
  project = TEST_PROJECT,
): Promise<void> {
  return keepKnown(app, knownByHand(batch), project);
}

export function readKnown(
  { store }: Pick<TestApplication, "store">,
  project = TEST_PROJECT,
): Promise<KnownOfEntryBatch | undefined> {
  return store.transaction((tx) => tx.knownOfEntryBatchIn(originOf(project)));
}

export function leaveNoticeBeforeWorkOf(
  { store }: Pick<TestApplication, "store">,
  stream: StreamId,
  project = TEST_PROJECT,
): Promise<void> {
  const ofStream = { stream, origin: originOf(project) };
  return store.transaction(async (tx) => {
    const waiting = (await tx.pendingEffects()).filter((each) => each.stream === stream);
    for (const each of waiting) await tx.completeEffect(each.id);
    await tx.enqueue([
      {
        id: EffectIdSchema.parse(`notice-of-${stream}`),
        ...ofStream,
        effect: { kind: "Announce", ending: "parked" },
      },
      ...waiting.map(({ id, effect }) => ({
        id: EffectIdSchema.parse(`${id}-again`),
        ...ofStream,
        effect,
      })),
    ]);
  });
}

export function keepStanding(
  app: Pick<TestApplication, "store" | "world">,
  streams: readonly StreamId[],
  batch: Omit<BatchByHand, "standing"> = {},
): Promise<void> {
  const known = knownByHand({ ...batch, standing: streams });
  const standing = streams.map((stream) => ({ stream, head: app.world.memory.headOf(stream) }));
  return keepKnown(app, KnownOfEntryBatchSchema.parse({ ...known, batch: { ...known.batch, standing } }));
}

export function noteIntegrationsThatFail({ world }: Pick<TestApplication, "world">): StreamId[] {
  const ordered: StreamId[] = [];
  const noteAndFail = (stream: StreamId) => {
    ordered.push(stream);
    throw new Error("The remote did not answer.");
  };
  world.onIntegrate = noteAndFail;
  world.putOwnCommitsOnTopOf = async (_, stream) => noteAndFail(stream);
  return ordered;
}

export function noteTakingsBack({ world }: Pick<TestApplication, "world">): StreamId[] {
  const takenBack: StreamId[] = [];
  const takeBack = world.takeBackToOwnCommits;
  world.takeBackToOwnCommits = (project, stream) => {
    takenBack.push(stream);
    return takeBack(project, stream);
  };
  return takenBack;
}

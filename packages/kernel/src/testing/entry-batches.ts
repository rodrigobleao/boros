import {
  chooseNextOfEntryBatch,
  type EntryBatch,
  type HappenedToEntryBatch,
  type KnownOfEntryBatch,
  keepEntryBatchAfter,
} from "../scheduling/entry-batch.ts";
import type { EntryLine } from "../scheduling/entry-line.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { originNamed } from "./streams-with-logs.ts";
import { commitNumber } from "./walk.ts";

export const SHOP = originNamed("acme", "shop");
export const [a, b, c, d] = [
  StreamIdSchema.parse("a"),
  StreamIdSchema.parse("b"),
  StreamIdSchema.parse("c"),
  StreamIdSchema.parse("d"),
];
type Name = typeof a;

export const HEADS = { a: commitNumber(1), b: commitNumber(2), c: commitNumber(3), d: commitNumber(4) };
export const OTHER_HEAD = commitNumber(9);
export const standsA = { stream: a, head: HEADS.a };
export const standsB = { stream: b, head: HEADS.b };
export const standsC = { stream: c, head: HEADS.c };

export const lineOf = (first: Name, ...behind: Name[]): EntryLine => ({ ...SHOP, first, behind });

export const OUTSIDE = { left: [], putOnAnother: [] };
export const NONE_STANDS: EntryBatch = { stage: "gathering", standing: [], ...OUTSIDE };

export const knownWith = (batch: EntryBatch, more: Partial<KnownOfEntryBatch> = {}): KnownOfEntryBatch => ({
  alone: [],
  batch,
  ...more,
});

export const gathering = (...standing: (typeof standsA)[]): EntryBatch => ({
  ...NONE_STANDS,
  stage: "gathering",
  standing,
  putOnAnother: standing.slice(1).map(({ stream }) => stream),
});

export const batchOfThree = (stage: "closed" | "passed" | "entering"): EntryBatch => ({
  stage,
  standing: [standsA, standsB, standsC],
  left: [],
  putOnAnother: [b, c],
});

export const after = (known: KnownOfEntryBatch | undefined, ...happened: HappenedToEntryBatch[]) =>
  happened.reduce<KnownOfEntryBatch | undefined>(keepEntryBatchAfter, known);

export const turnOf = (line: EntryLine, known: KnownOfEntryBatch | undefined, number: number) => {
  const { line: answered, does } = chooseNextOfEntryBatch(line, known, number);
  return [[answered.first, ...answered.behind].join(" "), does];
};

export const PUT_ON_TRUNK = { kind: "put_on_trunk" };

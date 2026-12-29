import {
  MAX_OPEN_TROUBLES,
  type OpenTrouble,
  type OpenTroubleKeeper,
  OpenTroubleSchema,
} from "../log/open-troubles.ts";

export type PlacedTrouble = { readonly trouble: OpenTrouble; readonly place: number };

function compareFromOldest(one: PlacedTrouble, other: PlacedTrouble): number {
  const [first, second] = [one.trouble, other.trouble];
  if (first.since !== second.since) return first.since - second.since;
  if (first.about !== second.about) return first.about < second.about ? -1 : 1;
  return one.place - other.place;
}

function readOpenTrouble({ trouble }: PlacedTrouble): OpenTrouble[] {
  const parsed = OpenTroubleSchema.safeParse(trouble);
  return parsed.success ? [parsed.data] : [];
}

export function keepOpenTroublesIn(tables: { openTroubles: readonly PlacedTrouble[] }): OpenTroubleKeeper {
  return {
    openTroubles: () => tables.openTroubles.flatMap(readOpenTrouble),
    dropOpenTroubles: () => {
      tables.openTroubles = [];
    },
    replaceOpenTroubles: ({ kind, about }, wrong) => {
      const ofOthers = tables.openTroubles.filter(({ trouble }) => trouble.about !== about);
      const ofThisThing = wrong.map((words, place) => ({ trouble: { kind, about, ...words }, place }));
      tables.openTroubles = [...ofOthers, ...ofThisThing].sort(compareFromOldest).slice(-MAX_OPEN_TROUBLES);
    },
  };
}

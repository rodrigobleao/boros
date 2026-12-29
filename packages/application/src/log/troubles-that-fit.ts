import type { OpenTrouble } from "./open-troubles.ts";

// why: a fault that names a new thing each time would fill the store; held by "keeps the newest when each is of another thing"
export const MAX_OPEN_TROUBLES = 50;

type PlacedTrouble = { readonly trouble: OpenTrouble; readonly placeFromNewestOfThing: number };

function placeAmongOwnThing(ofOneThing: readonly OpenTrouble[]): PlacedTrouble[] {
  return ofOneThing.map((trouble, index) => ({ trouble, placeFromNewestOfThing: ofOneThing.length - index }));
}

function compareFromFirstToKeep(one: PlacedTrouble, other: PlacedTrouble): number {
  const [first, second] = [one.trouble, other.trouble];
  const lastingFirst = Number(second.kind === "lasting") - Number(first.kind === "lasting");
  // why: a thing that goes wrong in many ways would push out the only trouble of another; held by "never lets one thing push out the only trouble of another: %s"
  const newestOfEachThingFirst = one.placeFromNewestOfThing - other.placeFromNewestOfThing;
  const inOneOrder = first.about.localeCompare(second.about);
  return lastingFirst || newestOfEachThingFirst || second.since - first.since || inOneOrder;
}

export function listTroublesThatFit(open: readonly OpenTrouble[]): readonly OpenTrouble[] {
  const things = Map.groupBy(open, ({ about }) => about);
  const placed = [...things.values()].flatMap(placeAmongOwnThing).sort(compareFromFirstToKeep);
  const fitting = new Set(placed.slice(0, MAX_OPEN_TROUBLES).map(({ trouble }) => trouble));
  return open.filter((trouble) => fitting.has(trouble));
}

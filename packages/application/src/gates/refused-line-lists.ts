import { LINE_THAT_OPENS_REFUSED_LINES } from "@boros/kernel";
import { isLineReplacedForKeys } from "../shared/lines-that-hold-keys.ts";

export type RefusedLine = { readonly place: string; readonly wrongs: readonly string[] };

export type GatheredLists<Check> = {
  readonly refused: readonly RefusedLine[];
  readonly checksWithLists: readonly Check[];
  readonly aroundListsOfFirst: string;
};

export type PlacedText = { readonly place: string; readonly wrong: string };

export type OutputParts = {
  readonly listed: readonly PlacedText[];
  readonly around: readonly string[];
  readonly isListBrokenByKey: boolean;
};

const PLACE_AT_LINE_START = /^[^\s:]+:[1-9]\d*(?= |$)/;

export function readPlacedText(line: string): PlacedText | undefined {
  const place = PLACE_AT_LINE_START.exec(line)?.[0];
  return place === undefined ? undefined : { place, wrong: line.slice(place.length).trim() };
}

export function partListsFromRest(printed: string): OutputParts {
  const listed: PlacedText[] = [];
  const around: string[] = [];
  let isInList = false;
  let isListBrokenByKey = false;
  for (const line of printed.split("\n").map((text) => text.replace(/\r$/, ""))) {
    const isOpening = line === LINE_THAT_OPENS_REFUSED_LINES;
    const entry: PlacedText | undefined = isInList ? readPlacedText(line) : undefined;
    if (entry !== undefined) listed.push(entry);
    else if (!isOpening) around.push(line);
    if (isInList && isLineReplacedForKeys(line)) isListBrokenByKey = true;
    isInList = isOpening || entry !== undefined;
  }
  return { listed, around, isListBrokenByKey };
}

function gatherWrongsOfEachPlace(outputs: readonly OutputParts[]): Map<string, string[]> {
  const listed = outputs.flatMap((parts) => parts.listed);
  // why: the mutation tool leaves what is wrong at a line out of its list when it has no room, and says it only further up; held by "says with a refused line what an output with a list says of it outside the list"
  const elsewhere = outputs.flatMap(({ around }) => around.flatMap((line) => readPlacedText(line) ?? []));
  const wrongsOfEachPlace = new Map<string, string[]>(listed.map(({ place }) => [place, []]));
  for (const { place, wrong } of [...listed, ...elsewhere]) {
    const wrongs = wrongsOfEachPlace.get(place);
    if (wrongs === undefined || wrong === "" || wrongs.some((told) => told.includes(wrong))) continue;
    wrongs.push(wrong);
  }
  return wrongsOfEachPlace;
}

function tellRestOnce(around: readonly string[], isRefused: (place: string) => boolean): string {
  const rest = around.filter((line, index) => {
    const placed = readPlacedText(line);
    if (placed !== undefined && isRefused(placed.place)) return false;
    // why: the job that sums the shards up prints what to do once for each of them, and that would take the room of the other checks; held by "tells once what the job that sums the shards up printed for each of them"
    return line === "" || around.lastIndexOf(line) === index;
  });
  return rest.join("\n").trim();
}

export function gatherRefusedLines<Check extends { readonly printed: string }>(
  checks: readonly Check[],
): GatheredLists<Check> | undefined {
  const outputs = checks
    .map((check) => ({ check, ...partListsFromRest(check.printed) }))
    .filter(({ listed }) => listed.length > 0);
  const [first] = outputs;
  if (first === undefined) return undefined;
  const wrongsOfEachPlace = gatherWrongsOfEachPlace(outputs);
  return {
    refused: [...wrongsOfEachPlace].map(([place, wrongs]) => ({ place, wrongs })),
    checksWithLists: outputs.map(({ check }) => check),
    aroundListsOfFirst: tellRestOnce(first.around, (place) => wrongsOfEachPlace.has(place)),
  };
}

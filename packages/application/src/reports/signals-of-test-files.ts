import type { StreamId } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { type Days, nameFirstStreams, type SignalOfKind } from "../readings/signal.ts";
import { dropTestsLeftOutByMutation } from "./tests-left-out-by-mutation.ts";

export const FEWEST_STREAMS_REFUSED = 3;

const ESCAPE = "\u001b";
const COLOR_CODE = new RegExp(`${ESCAPE}\\[[\\d;:]*m`, "g");

const WORD_OF_PATH_CHARACTERS = /[^\s"'`<>|*,;:=()]+/g;
const NAME_OF_TEST_FILE = /[^/]\.(?:test|spec)\.[^/]+$/;

function listTestFilesNamedIn(printed: string): string[] {
  const told = dropTestsLeftOutByMutation(printed.replace(COLOR_CODE, ""));
  const words = told.match(WORD_OF_PATH_CHARACTERS) ?? [];
  return words.map((word) => word.replace(/\.+$/, "")).filter((word) => NAME_OF_TEST_FILE.test(word));
}

export function findRefusedTestFiles(
  histories: readonly (readonly StoredEvent[])[],
  { since, until }: Days,
): SignalOfKind<"refused_test_file">[] {
  const refusedIn = new Map<string, Set<StreamId>>();
  const events = histories
    .flat()
    .filter(({ meta }) => meta.occurredAt >= since && meta.occurredAt <= until)
    .sort((one, other) => one.meta.occurredAt - other.meta.occurredAt);
  for (const { body, meta } of events) {
    if (body.type !== "GatesFailed" && body.type !== "GatesAskedAgain") continue;
    for (const path of listTestFilesNamedIn(body.detail)) {
      refusedIn.set(path, (refusedIn.get(path) ?? new Set()).add(meta.stream));
    }
  }
  return [...refusedIn]
    .map(([path, streams]) => ({
      kind: "refused_test_file" as const,
      streams: nameFirstStreams(streams),
      path,
    }))
    .filter(({ streams }) => streams.count >= FEWEST_STREAMS_REFUSED)
    .sort((one, other) => other.streams.count - one.streams.count);
}

import { MAX_KEPT_ENTRIES, MAX_NAMED_PATHS_OF_ENTRY } from "../comparison/trunk-comparison.ts";
import { CommitIdSchema, MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { MAX_CHANGED_PATH_CHARS } from "../plan/risk.ts";
import type { StreamCommand } from "../state/commands.ts";
import type { StreamState } from "../state/state.ts";

export type RecordTrunkCompared = Extract<StreamCommand, { type: "RecordTrunkCompared" }>;
type EntryRead = RecordTrunkCompared["entries"][number];

const FIRST_TRUNK_IN_A_WALK = 0x1000;
const TURNS_IN_A_WALK_WITH_ONE_TRUNK = 32;

const commitOfTrunk = (number: number) =>
  CommitIdSchema.parse((FIRST_TRUNK_IN_A_WALK + number).toString(16).padStart(40, "7"));

const PATHS_OF_EACH_ENTRY_IN_A_WALK = [["docs/orders.txt"], ["src/model.ts", "docs/orders.txt"], []];

export function trunkComparedAt(turn: number): RecordTrunkCompared {
  const trunk = Math.floor(turn / TURNS_IN_A_WALK_WITH_ONE_TRUNK) + 1;
  return {
    type: "RecordTrunkCompared",
    from: commitOfTrunk(trunk - 1),
    to: commitOfTrunk(trunk),
    entries: PATHS_OF_EACH_ENTRY_IN_A_WALK.slice(trunk % 2).map((paths, index) => ({
      commit: index === 0 ? commitOfTrunk(trunk) : commitOfTrunk(trunk * 100 + index),
      title: `feat: what entered ${trunk}, entry ${index}`,
      paths,
    })),
    pathsOfStream: trunk % 3 === 0 ? [] : ["src/model.ts"],
  };
}

export function touchedByTrunkAt(state: StreamState): StreamCommand[] {
  if (state.comparedWithTrunk === undefined || !("ask" in state)) return [];
  return [{ type: "ReportTrunkTouchesWork", ask: state.ask }];
}

export function leaveOutTrunkCompared({ comparedWithTrunk: _compared, ...rest }: StreamState): StreamState {
  return rest;
}

function everyPathAtItsLimit(name: string): string[] {
  return Array.from({ length: MAX_NAMED_PATHS_OF_ENTRY + 1 }, (_, index) =>
    `${name}/${index}/`.padEnd(MAX_CHANGED_PATH_CHARS, "x"),
  );
}

export function fullTrunkComparison(command: RecordTrunkCompared): RecordTrunkCompared {
  const paths = everyPathAtItsLimit("src");
  const entries = Array.from(
    { length: MAX_KEPT_ENTRIES + 1 },
    (_, index): EntryRead => ({
      commit: CommitIdSchema.parse(index.toString(16).padStart(64, "0")),
      title: `entry ${index} `.padEnd(MAX_SUMMARY_CHARS, "x"),
      paths,
    }),
  );
  return { ...command, entries, pathsOfStream: paths };
}

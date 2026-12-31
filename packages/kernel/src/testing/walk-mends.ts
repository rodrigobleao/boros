import { MAX_PATH_CHARS } from "../plan/path-pattern.ts";
import type { TriedMendWent } from "../plan/short-mend.ts";
import {
  MAX_LINES_WITH_UNNOTICED_CHANGES,
  MAX_WRONG_AT_LINE_CHARS,
  type UnnoticedChanges,
} from "../plan/unnoticed.ts";
import type { StreamEvent } from "../state/events.ts";

export function isOfMend({ type }: StreamEvent): boolean {
  return type === "ShortMendOpened" || type === "MendWent";
}

export function leaveOutEventsOfMends(events: readonly StreamEvent[]): StreamEvent[] {
  return events.filter((event) => !isOfMend(event));
}

const SHORT_MEND_LINES_OF_POLICIES = [0, 1, 3, 5, 20];

export function shortMendLinesAt(choice: number): number | undefined {
  return SHORT_MEND_LINES_OF_POLICIES[choice % SHORT_MEND_LINES_OF_POLICIES.length];
}

function linesWithUnnoticedChanges(count: number): UnnoticedChanges {
  const lines = Array.from({ length: count }, (_, index) => ({
    path: "src/model.ts",
    line: index + 1,
    wrong: "`round();` left out",
  }));
  return { kind: "lines", lines };
}

const TOLD_OF_UNNOTICED_CHANGES: readonly (UnnoticedChanges | undefined)[] = [
  linesWithUnnoticedChanges(1),
  undefined,
  linesWithUnnoticedChanges(3),
  { kind: "not_alone" },
  linesWithUnnoticedChanges(6),
  { kind: "unreadable" },
  { kind: "too_many_lines", count: MAX_LINES_WITH_UNNOTICED_CHANGES + 1 },
];

type MayTellUnnoticedChanges = { readonly unnoticedChanges?: UnnoticedChanges | undefined };

export function unnoticedChangesAt(turn: number): { unnoticedChanges?: UnnoticedChanges } {
  const unnoticedChanges = TOLD_OF_UNNOTICED_CHANGES[turn % TOLD_OF_UNNOTICED_CHANGES.length];
  return unnoticedChanges === undefined ? {} : { unnoticedChanges };
}

export function fullUnnoticedChanges({ unnoticedChanges }: MayTellUnnoticedChanges): {
  unnoticedChanges?: UnnoticedChanges;
} {
  if (unnoticedChanges?.kind !== "lines") return {};
  const path = "src/".padEnd(MAX_PATH_CHARS, "x");
  const wrong = "`round();` left out".padEnd(MAX_WRONG_AT_LINE_CHARS, "x");
  const lines = Array.from({ length: MAX_LINES_WITH_UNNOTICED_CHANGES }, (_, index) => ({
    path,
    line: index + 1,
    wrong,
  }));
  return { unnoticedChanges: { kind: "lines", lines } };
}

type WentWhole = Extract<TriedMendWent, { kind: "whole" }>;

const TOLD_OF_WHOLE_WAY: readonly (WentWhole | undefined)[] = [
  undefined,
  { kind: "whole", why: { kind: "not_only_tests" } },
  { kind: "whole", why: { kind: "loosens_test" } },
  { kind: "whole", why: { kind: "still_unnoticed" } },
  { kind: "whole", why: { kind: "could_not_be_tried" } },
];

export function mendWentWholeAt(turn: number): { mendWent?: WentWhole } {
  const mendWent = TOLD_OF_WHOLE_WAY[turn % TOLD_OF_WHOLE_WAY.length];
  return mendWent === undefined ? {} : { mendWent };
}

export function mendWentAt(turn: number): { mendWent?: TriedMendWent } {
  return turn % 2 === 0 ? { mendWent: { kind: "short" } } : mendWentWholeAt(turn);
}

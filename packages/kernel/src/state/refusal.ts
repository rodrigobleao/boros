import { z } from "zod";
import { GateNameSchema, StepIndexSchema } from "../plan/plan.ts";
import type { StepFailure } from "../plan/run.ts";
import { PRINTED_BEFORE_PATH, readLinesNamedInRefusal } from "./refused-lines.ts";

type WhoRefused =
  | { readonly kind: "gate"; readonly gate: string }
  | { readonly kind: "clash" | "run"; readonly gate?: never };

export type Refusal = WhoRefused & { readonly step: number; readonly lines: readonly string[] };

const whatWasRefused = { step: StepIndexSchema, lines: z.array(z.string().min(1)).readonly() };

export const RefusalOfOtherLinesSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("gate"), gate: GateNameSchema, ...whatWasRefused }),
  z.object({ kind: z.literal("clash"), ...whatWasRefused }),
]);
export type RefusalOfOtherLines = z.infer<typeof RefusalOfOtherLinesSchema>;

type FeedbackOfRefusal = Exclude<StepFailure, { readonly kind: "review_rejected" | "out_of_reach" }>;

const TIME_OR_ADDRESS = /^(?:[^\p{L}]*|[\d-]+T\d+|\/*localhost)$/u;

function listPlacesNamedByGate(detail: string): string[] {
  return readLinesNamedInRefusal(detail)
    .map(({ path, line }) => ({ path: path.replace(PRINTED_BEFORE_PATH, ""), line }))
    .filter(({ path }) => !TIME_OR_ADDRESS.test(path))
    .map(({ path, line }) => `${path}:${line}`);
}

function sortEachLineOnce(lines: readonly string[] | undefined): string[] {
  return [...new Set(lines)].sort();
}

export function readWhatRefusalIsAbout(feedback: FeedbackOfRefusal, step: number): Refusal {
  switch (feedback.kind) {
    case "gate_failed":
    case "change_refused":
    case "broken_after_rebase": {
      const lines = sortEachLineOnce(listPlacesNamedByGate(feedback.detail));
      return { kind: "gate", gate: feedback.gate, step, lines };
    }
    case "conflict":
      return { kind: "clash", step, lines: sortEachLineOnce(feedback.clashing?.paths) };
    case "run_failed":
    case "past_limit":
      return { kind: "run", step, lines: [] };
  }
}

export function isSameRefusal(one: Refusal, other: Refusal): boolean {
  const nameSameLines =
    one.lines.length === other.lines.length && one.lines.every((line, place) => line === other.lines[place]);
  if (one.kind !== other.kind || one.gate !== other.gate || !nameSameLines) return false;
  return one.lines.length > 0 || one.step === other.step;
}

export function isRefusalOfOtherLines(
  refusal: Refusal,
  earlierOfStep: readonly Refusal[],
): refusal is RefusalOfOtherLines {
  if (refusal.kind === "run" || earlierOfStep.length === 0) return false;
  return !earlierOfStep.some((earlier) => isSameRefusal(earlier, refusal));
}

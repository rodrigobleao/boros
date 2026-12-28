import { z } from "zod";
import { hasAnythingMovedSinceAnyAnalyst, wasLetGoOnAfter } from "./movement.ts";
import { readWhatRefusalIsAbout } from "./refusal.ts";
import type { AnalyzingAtLadderEnd } from "./state.ts";

export const GoOnAtLadderEndSchema = z.enum(["may_be_answered", "nothing_moved", "let_go_on_already"]);
export type GoOnAtLadderEnd = z.infer<typeof GoOnAtLadderEndSchema>;

export function judgeGoOnAtLadderEnd({
  movement,
  failure,
  step,
}: Pick<AnalyzingAtLadderEnd, "movement" | "failure" | "step">): GoOnAtLadderEnd {
  if (!hasAnythingMovedSinceAnyAnalyst(movement)) return "nothing_moved";
  if (wasLetGoOnAfter(movement, readWhatRefusalIsAbout(failure, step))) return "let_go_on_already";
  return "may_be_answered";
}

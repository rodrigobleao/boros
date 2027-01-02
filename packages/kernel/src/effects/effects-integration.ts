import { z } from "zod";
import { CommitsOfJoiningSchema } from "../plan/clashing-paths.ts";
import { AskSchema, CommitIdSchema } from "../plan/plan.ts";
import type { StateIn } from "../state/evolution.ts";
import { isRoundOwed } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import type { Wanted } from "./effects.ts";

export const IntegrateSchema = z.object({
  kind: z.literal("Integrate"),
  ask: AskSchema,
  head: CommitIdSchema,
  roundOwed: z.literal(true).optional(),
  joiningUndone: CommitsOfJoiningSchema.optional(),
});

function copyUndoneJoiningWhenThere({ joiningUndone }: StateIn<"integrating">) {
  if (joiningUndone === undefined) return {};
  const { head, from, onto } = joiningUndone;
  return { joiningUndone: { head, from, onto } };
}

export function askTrunkToTakeStream(after: StreamState): Wanted[] {
  if (after.status !== "integrating") return [];
  const owed = isRoundOwed(after) ? ({ roundOwed: true } as const) : {};
  return [{ kind: "Integrate", head: after.head, ...owed, ...copyUndoneJoiningWhenThere(after) }];
}

import { z } from "zod";
import type { InspectorTool } from "../inspector/types";
import { HeadAction } from "../sessions/protocol";

/** Runs one head action as the fenced-block path would, and tells what happened. */
export type ActionRunner = (action: HeadAction) => Promise<string>;

/** The name a head knows an action's tool by. */
export function actionToolName(action: string): string {
  return `boros_${action}`;
}

/**
 * Every head action as a tool (HEART-133): the head gets its result in the same turn and can call another tool that
 * builds on it. The input is the action's own schema; what it cannot satisfy is told, never thrown.
 */
export function actionTools(run: ActionRunner): InspectorTool[] {
  return HeadAction.options.map((option) => {
    const name = option.shape.action.value;
    const fields = Object.fromEntries(
      Object.entries(option.shape).filter(([key]) => key !== "action"),
    ) as z.ZodRawShape;
    const tool = actionToolName(name);
    return {
      name: tool,
      description: `Run the ${name} action now and get its result. A refused or failed action says why; one that waits for the user's confirmation says so and runs when they confirm.`,
      input: z.object(fields),
      readOnly: false as const,
      handler: async (raw) => {
        const parsed = HeadAction.safeParse({ ...(typeof raw === "object" && raw ? raw : {}), action: name });
        if (!parsed.success)
          return `Invalid input for ${tool}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`;
        try {
          return await run(parsed.data);
        } catch (e) {
          return `${tool} failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
    };
  });
}

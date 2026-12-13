import type { SessionKind } from "@boros/shared";
import { z } from "zod";
import { maskSecrets } from "../transcripts/mask";
import { cardTools } from "./cards";
import { ciTools } from "./ci";
import { economyTools } from "./economy";
import { heartTools } from "./heart-state";
import { logTools } from "./logs";
import { machineTools } from "./machine";
import { notificationTools } from "./notifications";
import { page } from "./page";
import { queueTools } from "./queues";
import { sessionTools } from "./sessions";
import type { InspectorContext, InspectorTool, InspectorToolDef } from "./types";

/**
 * Every inspector tool, by group. A new group is one more module here: nothing outside apps/heart/src/inspector
 * changes (ADR 0049).
 */
const GROUPS: ReadonlyArray<ReadonlyArray<InspectorToolDef<z.ZodRawShape>>> = [
  cardTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  sessionTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  notificationTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  queueTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  economyTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  machineTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  heartTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  ciTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
  logTools as ReadonlyArray<InspectorToolDef<z.ZodRawShape>>,
];

/**
 * The sessions that get the inspector: heads (every chat, the global one included), the judge and rescue. Fangs,
 * reviewers and research never do: what they need is in their brief (ADR 0049).
 */
const INSPECTING: ReadonlySet<SessionKind> = new Set<SessionKind>(["head", "global", "judge", "rescue"]);

export function inspects(kind: SessionKind): boolean {
  return INSPECTING.has(kind);
}

/** The sessions that also get action tools (HEART-133): heads, which otherwise write fenced blocks. */
export function acts(kind: SessionKind): boolean {
  return kind === "head" || kind === "global";
}

const cursor = z
  .string()
  .max(20)
  .optional()
  .describe("The cursor a previous answer gave, for its next page.");

/** A definition made runtime-neutral: its input validated, its output masked and paged, its failures told. */
function bind(def: InspectorToolDef<z.ZodRawShape>, ctx: InspectorContext): InspectorTool {
  const input = z.object({ ...def.input, cursor });
  return {
    name: def.name,
    description: def.description,
    input,
    handler: async (raw) => {
      const parsed = input.safeParse(raw ?? {});
      if (!parsed.success)
        return maskSecrets(
          `Invalid input for ${def.name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
        );
      const { cursor: at, ...rest } = parsed.data;
      try {
        return page(await def.run(ctx, rest), at);
      } catch (e) {
        return maskSecrets(`${def.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}

/** The inspector tools for one session, reading what `ctx` gives. */
export function inspectorTools(ctx: InspectorContext): InspectorTool[] {
  return GROUPS.flat().map((def) => bind(def, ctx));
}

/** Every registered tool's name. */
export function inspectorToolNames(): string[] {
  return GROUPS.flat().map((def) => def.name);
}

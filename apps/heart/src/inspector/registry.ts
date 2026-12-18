import type { Role, SessionKind } from "@boros/shared";
import { z } from "zod";
import {
  countRetrieval,
  HISTORY_DESCRIPTION,
  HISTORY_INPUT,
  HISTORY_TOOL,
  openRetrievals,
  readHistory,
} from "../pipeline/rescue-history";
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

/**
 * A card's rescue round (#1281): a fang session in the rescue role. It gets none of the inspector's tools, only the
 * history tool of its own card (`rescueHistoryTools`).
 */
export function rescueRound(session: { kind: SessionKind; role: Role }): boolean {
  return session.kind === "fang" && session.role === "rescue";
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

/**
 * The one tool of a card's rescue round (#1281): its own card's recorded history, read-only, masked and paged like
 * every inspector answer. A read outside that card's permitted history is refused, never answered. Each answered
 * read counts as a retrieval of the round.
 */
export function rescueHistoryTools(
  ctx: Pick<InspectorContext, "db" | "project">,
  card: string,
): InspectorTool[] {
  if (ctx.project === null) return [];
  const scope = { project: ctx.project, card };
  openRetrievals(scope);
  const input = z.object({ ...HISTORY_INPUT, cursor });
  return [
    {
      name: HISTORY_TOOL,
      description: HISTORY_DESCRIPTION,
      input,
      handler: async (raw) => {
        const parsed = input.safeParse(raw ?? {});
        if (!parsed.success)
          return maskSecrets(
            `Invalid input for ${HISTORY_TOOL}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
          );
        const { cursor: at, ...rest } = parsed.data;
        try {
          const answer = readHistory(ctx.db, scope, rest);
          if ("refused" in answer) return maskSecrets(answer.refused);
          countRetrieval(scope);
          return page(answer.text, at);
        } catch (e) {
          return maskSecrets(`${HISTORY_TOOL} failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    },
  ];
}

/** Every registered tool's name. */
export function inspectorToolNames(): string[] {
  return GROUPS.flat().map((def) => def.name);
}

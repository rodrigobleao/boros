import type { Incident } from "@boros/shared";
import { type ActionRunner, actionToolName, actionTools } from "../heart/action-tools";
import type { InspectorTool } from "../inspector/types";
import type { HeadAction } from "../sessions/protocol";
import type { OperatorActed } from "./report";

/**
 * The head actions the operator may call (ADR 0087 part 5: a fixed tool set): every action that carries a reason, the
 * operator and heart actions of ADR 0043 included, and `create_cards` for fix cards. Chat-only actions (replies,
 * interviews, prey adoption, projects, releases, memory, commands) are not its tools, so it cannot call them. Nor are
 * eat, bask and resume_quota: the eat state is the user's, and an automatic turn is always refused them (FIX-232).
 */
export const OPERATOR_ACTIONS = [
  "create_cards",
  "update_card",
  "cancel_card",
  "close_card",
  "retry_card",
  "set_priority",
  "bite",
  "pause_interviews",
  "resume_interviews",
  "skip_interview",
  "requeue_interview",
  "restart_heart",
  "update_heart",
  "run_doctor",
  "set_setting",
] as const satisfies ReadonlyArray<HeadAction["action"]>;

/** The longest reason a head action accepts. */
const REASON_MAX = 2_000;

/** An action's reason with the incident it answers, so the digest and the undo log say why the operator acted. */
export function incidentReason(incident: Pick<Incident, "id" | "detector">, reason: unknown): string {
  const own = typeof reason === "string" && reason.trim() !== "" ? reason.trim() : "no reason given";
  return `Incident #${incident.id} (${incident.detector}): ${own}`.slice(0, REASON_MAX);
}

/** The tool's input with the incident as reason: a card it files says which incident it is for. */
function withIncident(incident: Pick<Incident, "id" | "detector">, tool: string, raw: unknown): unknown {
  const input: Record<string, unknown> = typeof raw === "object" && raw !== null ? { ...raw } : {};
  if (tool !== actionToolName("create_cards"))
    return { ...input, reason: incidentReason(incident, input.reason) };
  const cards = Array.isArray(input.cards) ? input.cards : [];
  return {
    ...input,
    cards: cards.map((card: unknown) => {
      if (typeof card !== "object" || card === null) return card;
      const c = card as Record<string, unknown>;
      const note = `Filed by the operator for incident #${incident.id} (${incident.detector}).`;
      return { ...c, description: typeof c.description === "string" ? `${c.description}\n\n${note}` : note };
    }),
  };
}

export interface OperatorToolsOptions {
  incident: Pick<Incident, "id" | "detector">;
  /** Runs one head action as a head's tool call does (`Heart.toolAction`): same checks, undo log and digest. */
  run: ActionRunner;
  /** Why the operator must stop now (the kill switch, an open breaker, `enabled: false`); null when it may act. */
  hold: () => string | null;
  /** Told of every call, with what it answered: the report lists them. */
  acted: (call: OperatorActed) => void;
}

/**
 * The operator's action tools (HEART-130): the head's own (`actionTools`, ADR 0077) for `OPERATOR_ACTIONS`, each
 * called with the incident as its reason. A call while the operator is held is refused and runs nothing.
 */
export function operatorTools(opts: OperatorToolsOptions): InspectorTool[] {
  const allowed = new Set<string>(OPERATOR_ACTIONS.map(actionToolName));
  return actionTools(opts.run)
    .filter((tool) => allowed.has(tool.name))
    .map((tool) => ({
      ...tool,
      description: `${tool.description} The incident you handle is recorded as its reason.`,
      handler: async (raw: unknown) => {
        const held = opts.hold();
        const result = held
          ? `${tool.name} refused: the operator is stopped (${held}).`
          : await tool.handler(withIncident(opts.incident, tool.name, raw));
        opts.acted({ tool: tool.name, result });
        return result;
      },
    }));
}

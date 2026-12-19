import type { ChatMode, SessionInfo } from "@boros/shared";
import type { AnalysisCost } from "../analysis/analysis";
import type { Heart } from "../heart";

/**
 * Starting an analysis from outside a head chat (HEART-83): the API, the CLI and the schedule. Each answers with the
 * chat the analysis opened and what the last analysis of the same type measurably cost, never an estimate.
 */

/** What the last analysis of a type cost, in words: its measured cost and tokens, or that none ran yet. */
export function lastCostText(type: string, last: AnalysisCost | null): string {
  if (!last) return `No ${type} analysis has finished yet, so there is no measured cost to show.`;
  const tokens = last.tokens === null ? "tokens not reported by its runtime" : `${last.tokens} tokens`;
  return `The last ${type} analysis cost $${last.costUsd.toFixed(2)} (${tokens}), measured when it ended at ${last.at}.`;
}

/** What a started analysis answers: its chat, the measured cost of the analysis before it, and the line to print. */
export interface StartedAnalysis {
  chat: SessionInfo;
  /** The last finished analysis of this type in the project; null when none finished. */
  last: AnalysisCost | null;
  reply: string;
}

/** Start the analysis of `type`, reading the last measured cost of its type first (the new one is not in it). */
export function requestAnalysis(h: Heart, project: string, type: string, mode?: ChatMode): StartedAnalysis {
  const last = h.lastAnalysis(project, type);
  const chat = h.startAnalysis(project, type, mode);
  return {
    chat,
    last,
    reply: `The ${type} analysis of ${project} runs in its own chat, "${chat.title}". ${lastCostText(type, last)}`,
  };
}

import type { Incident, OperatorMode, OperatorModeRow } from "@boros/shared";
import { z } from "zod";
// packages/shared/src/operator.ts is not exported from @boros/shared yet (a follow-up card adds it to its index).
import {
  OPERATOR_PROMOTE_AFTER,
  OPERATOR_PROPOSALS_KEPT,
  type OperatorProposal,
  type OperatorTypeView,
  type OperatorView,
  type ProposalScore,
} from "../../../../packages/shared/src/operator";
import type { InspectorTool } from "../inspector/types";

/** The kv key listing every incident type the operator has a record for (a JSON array of detectors). */
export const OPERATOR_TYPES_KEY = "operator.types";

/** The kv prefix of one incident type's record (`<prefix><detector>`). */
export const OPERATOR_TYPE_PREFIX = "operator.type.";

/** The kv prefix of one incident's proposal while it is open (`<prefix><incident id>`). */
export const OPERATOR_PROPOSAL_PREFIX = "operator.proposal.";

/** The prefix of the head's action tools (`boros_<action>`, ADR 0077). */
const TOOL_PREFIX = "boros_";

/** A head command's name from the tool the operator called: `boros_retry_card` is `retry_card`. */
export function commandOf(tool: string): string {
  return tool.startsWith(TOOL_PREFIX) ? tool.slice(TOOL_PREFIX.length) : tool;
}

/**
 * A proposal's score against the commands that ran while its incident was open: `no-proposal` when the operator
 * proposed nothing, `hit` when every command it proposed ran, `miss` otherwise.
 */
export function scoreProposal(proposed: readonly string[], ran: readonly string[]): ProposalScore {
  if (proposed.length === 0) return "no-proposal";
  const done = new Set(ran);
  return proposed.every((command) => done.has(command)) ? "hit" : "miss";
}

const Mode = z.enum(["shadow", "acting"]);

const StoredProposal = z.object({
  incident: z.number().int(),
  project: z.string(),
  closedAt: z.string(),
  mode: Mode,
  proposed: z.array(z.string()),
  ran: z.array(z.string()),
  score: z.enum(["hit", "miss", "no-proposal"]),
});

const StoredType = z.object({
  mode: Mode,
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  streak: z.number().int().nonnegative(),
  proposals: z.array(StoredProposal),
});
type StoredType = z.infer<typeof StoredType>;

const OpenProposal = z.object({ commands: z.array(z.string()), closed: z.boolean() });
type OpenProposal = z.infer<typeof OpenProposal>;

const Detectors = z.array(z.string());

const FRESH: StoredType = { mode: "shadow", hits: 0, misses: 0, streak: 0, proposals: [] };

export interface ShadowDeps {
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  now: () => Date;
  /** Consecutive hits that promote a type to acting; OPERATOR_PROMOTE_AFTER when not given. */
  promoteAfter?: () => number;
  warn?: (line: string) => void;
}

/** How an incident ended, as the verification tells the shadow record. */
export interface CloseInput {
  incident: Pick<Incident, "id" | "detector" | "project">;
  /** The head commands that ran in the incident's project while it was open. */
  ran: readonly string[];
  /** Whether the mitigation failed to hold and the user was asked (a miss in acting mode). */
  escalated: boolean;
}

/**
 * The operator's shadow mode (boros#1454, ADR 0087 part 7): every incident type starts in shadow mode, where the
 * operator's tool calls are recorded as its proposal and nothing runs. When the incident closes the proposal is scored
 * against the commands that ran; `promoteAfter` consecutive hits promote the type to acting, and a miss in acting mode
 * demotes it back to shadow. The records live in kv, validated when read.
 */
export class OperatorShadow {
  constructor(private readonly d: ShadowDeps) {}

  /** The mode of an incident type: shadow until promoted. */
  mode(detector: string): OperatorMode {
    return this.record(detector).mode;
  }

  /** Records one command the operator called (or, in shadow mode, would have called) for an open incident. */
  propose(incident: Pick<Incident, "id">, tool: string): void {
    const open = this.openProposal(incident.id);
    if (open.closed) return;
    open.commands.push(commandOf(tool));
    this.d.kv.set(`${OPERATOR_PROPOSAL_PREFIX}${incident.id}`, JSON.stringify(open));
  }

  /**
   * The operator's tools for an incident, as its mode wants them: each call is recorded as the proposal; in shadow
   * mode it runs nothing and the operator is told so, in acting mode it runs the tool.
   */
  tools(incident: Pick<Incident, "id" | "detector">, tools: readonly InspectorTool[]): InspectorTool[] {
    return tools.map((tool) => ({
      ...tool,
      handler: async (raw: unknown) => {
        this.propose(incident, tool.name);
        if (this.mode(incident.detector) === "acting") return tool.handler(raw);
        return `${tool.name} not run: the operator is in shadow mode for ${incident.detector}. Your call is recorded as your proposal and scored when the incident closes.`;
      },
    }));
  }

  /**
   * Scores an incident's proposal at its close and updates its type's record: a hit raises the streak and promotes a
   * shadow type once it reaches `promoteAfter`; a miss resets it and demotes an acting type. Once per incident: a
   * close delivered again returns null and changes nothing.
   */
  close(input: CloseInput): OperatorProposal | null {
    const { incident } = input;
    const open = this.openProposal(incident.id);
    if (open.closed) return null;
    const record = this.record(incident.detector);
    const ran = [...new Set(input.ran)];
    const score: ProposalScore =
      record.mode === "acting" && input.escalated && open.commands.length > 0
        ? "miss"
        : scoreProposal(open.commands, ran);
    const proposal: OperatorProposal = {
      incident: incident.id,
      project: incident.project,
      closedAt: this.d.now().toISOString(),
      mode: record.mode,
      proposed: open.commands,
      ran,
      score,
    };
    const next: StoredType = {
      ...record,
      proposals: [proposal, ...record.proposals].slice(0, OPERATOR_PROPOSALS_KEPT),
    };
    if (score === "hit") {
      next.hits += 1;
      next.streak += 1;
      if (next.mode === "shadow" && next.streak >= this.promoteAfter()) {
        next.mode = "acting";
        next.streak = 0;
      }
    } else if (score === "miss") {
      next.misses += 1;
      next.streak = 0;
      next.mode = "shadow";
    }
    this.save(incident.detector, next);
    this.d.kv.set(
      `${OPERATOR_PROPOSAL_PREFIX}${incident.id}`,
      JSON.stringify({ commands: open.commands, closed: true } satisfies OpenProposal),
    );
    return proposal;
  }

  /** Every type's record, by detector, for GET /api/operator. */
  view(): OperatorView {
    const types: OperatorTypeView[] = this.detectors()
      .sort()
      .map((detector) => ({ detector, ...this.record(detector) }));
    return { promoteAfter: this.promoteAfter(), types };
  }

  /** The mode rows of GET /api/projects/:slug/incidents (`operatorModes`). */
  modes(): OperatorModeRow[] {
    return this.view().types.map(({ detector, mode, hits, misses }) => ({ detector, mode, hits, misses }));
  }

  private promoteAfter(): number {
    return Math.max(1, this.d.promoteAfter?.() ?? OPERATOR_PROMOTE_AFTER);
  }

  private record(detector: string): StoredType {
    return this.read(`${OPERATOR_TYPE_PREFIX}${detector}`, StoredType) ?? structuredClone(FRESH);
  }

  private save(detector: string, record: StoredType): void {
    this.d.kv.set(`${OPERATOR_TYPE_PREFIX}${detector}`, JSON.stringify(record));
    const known = this.detectors();
    if (!known.includes(detector)) this.d.kv.set(OPERATOR_TYPES_KEY, JSON.stringify([...known, detector]));
  }

  private detectors(): string[] {
    return this.read(OPERATOR_TYPES_KEY, Detectors) ?? [];
  }

  private openProposal(incident: number): OpenProposal {
    return (
      this.read(`${OPERATOR_PROPOSAL_PREFIX}${incident}`, OpenProposal) ?? { commands: [], closed: false }
    );
  }

  /** A kv value validated by its schema; null when absent, and null with a warning when it does not hold. */
  private read<T>(key: string, schema: z.ZodType<T>): T | null {
    const raw = this.d.kv.get(key);
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (e) {
      this.d.warn?.(`operator shadow: ${key} is not JSON (${e instanceof Error ? e.message : String(e)})`);
      return null;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    this.d.warn?.(`operator shadow: ${key} does not hold: ${parsed.error.message}`);
    return null;
  }
}

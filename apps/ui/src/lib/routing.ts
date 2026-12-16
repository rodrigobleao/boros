import {
  type AddableAi,
  type AiEntry,
  type AiPerformance,
  type CellResolution,
  chainFor,
  RISK_LEVELS,
  type Risk,
  ROLES,
  ROLES_WITHOUT_CARD_DATA,
  type Role,
  type RoutingChain,
  type RoutingMatrix,
  type SkipRule,
  type UnusableCell,
} from "@boros/shared";
import { ACTION_LABELS } from "./models";
import { costText } from "./usage";

/** The matrix's columns: the row default (no risk), then each risk. */
export const COLUMNS: ReadonlyArray<Risk | null> = [null, ...RISK_LEVELS];

export function columnLabel(risk: Risk | null): string {
  return risk === null ? "Row default" : `${risk[0]?.toUpperCase()}${risk.slice(1)} risk`;
}

/** A cell as the user names it: `Review · high risk`, `Review · row default`. */
export function cellName(role: Role, risk: Risk | null): string {
  return `${ACTION_LABELS[role]} · ${risk === null ? "row default" : `${risk} risk`}`;
}

/** Where a cell's chain comes from, as the cell says it. */
export function sourceLabel(risk: Risk | null, source: "cell" | "row"): string {
  if (risk === null) return "row default";
  return source === "cell" ? "set here" : "inherited from the row default";
}

/** What each rule that changed a pick is called in a cell. */
export const RULE_LABELS: Record<SkipRule, string> = {
  unknown: "not in the list",
  disabled: "runtime off",
  capability: "lacks a capability",
  isolation: "not isolated",
  not_installed: "not installed",
  resting: "resting",
  family: "same family as the author",
};

/** The chain a cell uses and where it comes from. */
export function cellChain(
  matrix: RoutingMatrix,
  role: Role,
  risk: Risk | null,
): { chain: RoutingChain; source: "cell" | "row" } {
  return chainFor(matrix[role], risk);
}

/**
 * Set a cell's own chain; null (or an empty chain) makes it inherit the row default again. The row default itself
 * never empties: an empty chain leaves it as it was.
 */
export function setCell(
  matrix: RoutingMatrix,
  role: Role,
  risk: Risk | null,
  chain: RoutingChain | null,
): RoutingMatrix {
  const value = chain && chain.length > 0 ? [...new Set(chain)] : null;
  if (risk === null) return value ? { ...matrix, [role]: { ...matrix[role], default: value } } : matrix;
  return { ...matrix, [role]: { ...matrix[role], [risk]: value } };
}

function sameChain(before: RoutingChain | null, after: RoutingChain | null): boolean {
  return (
    before === after ||
    (before !== null &&
      after !== null &&
      before.length === after.length &&
      before.every((id, index) => id === after[index]))
  );
}

export type RoutingPatch = Partial<Record<Role, Partial<RoutingMatrix[Role]>>>;

/** Send only changed fields so the settings merge can keep other tabs' edits. */
export function routingPatch(base: RoutingMatrix, draft: RoutingMatrix): RoutingPatch {
  const patch: RoutingPatch = {};
  for (const role of ROLES) {
    const before = base[role];
    const after = draft[role];
    if (before === after) continue;
    const row: Partial<RoutingMatrix[Role]> = {};
    if (!sameChain(before.default, after.default)) row.default = after.default;
    for (const risk of RISK_LEVELS) {
      if (!sameChain(before[risk], after[risk])) row[risk] = after[risk];
    }
    if (before.alternateFamily !== after.alternateFamily) row.alternateFamily = after.alternateFamily;
    if (Object.keys(row).length > 0) patch[role] = row;
  }
  return patch;
}

/** Preview the same field-by-field merge that PUT /api/settings will apply, including explicit nulls. */
export function applyRoutingPatch(matrix: RoutingMatrix, patch: RoutingPatch): RoutingMatrix {
  const next = { ...matrix };
  for (const role of ROLES) {
    if (patch[role]) next[role] = { ...matrix[role], ...patch[role] };
  }
  return next;
}

/** Switch a row's family alternation (a review avoids the author's model family). */
export function toggleAlternation(matrix: RoutingMatrix, role: Role): RoutingMatrix {
  return { ...matrix, [role]: { ...matrix[role], alternateFamily: !matrix[role].alternateFamily } };
}

/** Move a link up (-1) or down (+1) its chain, never past its ends. */
export function moveLink(chain: RoutingChain, index: number, delta: -1 | 1): RoutingChain {
  const to = index + delta;
  const a = chain[index];
  const b = chain[to];
  if (a === undefined || b === undefined) return chain;
  const out = [...chain];
  out[to] = a;
  out[index] = b;
  return out;
}

/** The cells whose own chain names an AI (inherited cells are covered by their row default). */
export function cellsUsing(matrix: RoutingMatrix, id: string): Array<{ role: Role; risk: Risk | null }> {
  return ROLES.flatMap((role) =>
    COLUMNS.filter((risk) => {
      const row = matrix[role];
      const own = risk === null ? row.default : row[risk];
      return own?.includes(id) ?? false;
    }).map((risk) => ({ role, risk })),
  );
}

export type Removal =
  | { ok: true; ais: AiEntry[]; matrix: RoutingMatrix; cells: Array<{ role: Role; risk: Risk | null }> }
  | { ok: false; reason: string };

/**
 * Remove an AI from the catalogue and from every chain that names it. A cell left empty inherits the row default; a
 * row default it was the only AI of cannot be left empty, so the removal is refused until another AI is set there.
 */
export function removeAi(ais: AiEntry[], matrix: RoutingMatrix, id: string): Removal {
  const cells = cellsUsing(matrix, id);
  const alone = ROLES.filter((role) => matrix[role].default.length === 1 && matrix[role].default[0] === id);
  if (alone.length > 0)
    return {
      ok: false,
      reason: `${id} is the only AI of ${alone.map((r) => cellName(r, null)).join(", ")}: add another there first.`,
    };
  if (ais.length <= 1) return { ok: false, reason: "The list needs at least one AI." };
  let next = matrix;
  for (const { role, risk } of cells) {
    const own = risk === null ? next[role].default : (next[role][risk] ?? []);
    next = setCell(
      next,
      role,
      risk,
      own.filter((x) => x !== id),
    );
  }
  return { ok: true, ais: ais.filter((e) => e.id !== id), matrix: next, cells };
}

/** The question asked before a removal: it names every cell that uses the AI. */
export function removalQuestion(id: string, cells: Array<{ role: Role; risk: Risk | null }>): string {
  if (cells.length === 0) return `Remove ${id}? No cell uses it.`;
  return `Remove ${id}? It leaves these cells: ${cells.map((c) => cellName(c.role, c.risk)).join(", ")}.`;
}

const FAMILY: Record<string, string> = { claude: "anthropic", codex: "openai" };

/** A new catalogue AI from an addable runtime and model, under an unused id. */
export function newAi(ais: AiEntry[], add: AddableAi): AiEntry {
  const base = `${add.runtime}-${add.model}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  const taken = new Set(ais.map((e) => e.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return {
    id,
    runtime: add.runtime,
    model: add.model,
    family: FAMILY[add.runtime] ?? add.runtime,
    authKind: add.authKind,
    capabilities: {
      toolUse: true,
      contextWindow: 200_000,
      reasoning: true,
      sandbox: true,
      web: true,
      resume: true,
    },
  };
}

/** `Add AI` only offers installed subscription or local runtimes' models that no AI of the list runs yet. */
export function addChoices(addable: AddableAi[], ais: AiEntry[]): AddableAi[] {
  return addable.filter(
    (a) =>
      a.authKind !== "apiKey" &&
      !ais.some((e) => e.runtime === a.runtime && e.model === a.model && !e.effort),
  );
}

/** The warning asked before saving a matrix that leaves roles with no usable AI; null when every cell has one. */
export function unusableWarning(unusable: UnusableCell[]): string | null {
  if (unusable.length === 0) return null;
  const names = unusable.map((c) => cellName(c.role, c.risk)).join(", ");
  return `No usable AI for: ${names}. Work in these cells will not start until one is. Save anyway?`;
}

/** The resolution of one cell in a list of them. */
export function findCell(
  cells: CellResolution[] | undefined,
  role: Role,
  risk: Risk | null,
): CellResolution | undefined {
  return cells?.find((c) => c.role === role && c.risk === risk);
}

/** The rules shown on a cell: one per rule that changed its pick, each once. */
export function cellRules(cell: CellResolution | undefined): SkipRule[] {
  if (!cell) return [];
  const rules = cell.chain.filter((l) => l.state !== "fallback").flatMap((l) => l.rules.map((r) => r.rule));
  return [...new Set(rules)];
}

/** The measured figures of an AI in a role; undefined while none were received for it. */
export function linkFigures(
  performance: AiPerformance[] | undefined,
  role: Role,
  ai: string,
): AiPerformance | undefined {
  return performance?.find((p) => p.role === role && p.ai === ai);
}

/** A link's last 30 days in a role, in one line. The sample count is always said; an unknown value is never 0. */
export function figuresText(role: Role, figures: AiPerformance): string {
  const samples = `${figures.samples} ${figures.samples === 1 ? "sample" : "samples"}`;
  if (ROLES_WITHOUT_CARD_DATA.includes(role)) return `no card data · ${samples}`;
  const success =
    figures.successRate === null ? "success: too few" : `${Math.round(figures.successRate * 100)}% success`;
  const cost =
    figures.costPerMergedCardUsd === null
      ? "cost per merged card: unknown"
      : `${costText(figures.costPerMergedCardUsd)} per merged card`;
  return `${success} · ${cost} · ${samples}`;
}

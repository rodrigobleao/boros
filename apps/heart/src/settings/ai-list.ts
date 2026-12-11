import {
  type LegacyAiEntry as AiEntry,
  RISK_LEVELS,
  type Risk,
  ROLES,
  type Role,
  type RoleAssignment,
  type RuntimeId,
  type Settings,
} from "@boros/shared";

/** What a runtime's models are, as far as the conversion of an old matrix can tell. */
const RUNTIME_TRAITS: Record<RuntimeId, Pick<AiEntry, "family" | "authKind">> = {
  claude: { family: "anthropic", authKind: "subscription" },
  codex: { family: "openai", authKind: "subscription" },
  fake: { family: "fake", authKind: "local" },
  // ACP agents (OpenCode…) are not in the old matrix; the family is the agent's own until an entry names the model's.
  acp: { family: "acp", authKind: "subscription" },
};

/** The capabilities converted entries get: the runtimes of the old matrix are full agent harnesses. */
const HARNESS_CAPABILITIES: AiEntry["capabilities"] = {
  toolUse: true,
  contextWindow: 200_000,
  reasoning: true,
  sandbox: true,
  web: true,
  resume: true,
};

type Runtimes = Settings["runtimes"];
type Matrix = Partial<Record<Role, RoleAssignment[]>>;

/** One AI as the conversion keys it: entries with the same key are the same AI and share their roles. */
interface Wanted {
  runtime: RuntimeId;
  model: string;
  effort?: AiEntry["effort"];
  riskCeiling: Risk;
  tier?: AiEntry["tier"];
}

const keyOf = (e: Wanted) => `${e.runtime}|${e.model}|${e.effort ?? ""}|${e.riskCeiling}|${e.tier ?? ""}`;

/**
 * A role's assignments in the old matrix, as the AIs the list needs, in order. The old matrix picked, for a risk, the
 * first usable assignment filtered on that risk, then the first unfiltered one. Each distinct preference is written
 * with the lowest risk ceiling that keeps it: for every risk, the first eligible entry is the one the matrix chose.
 */
function wantedFor(assignments: RoleAssignment[], runtimes: Runtimes): Wanted[] {
  const filtered = (a: RoleAssignment) => (a.risks ?? []).length > 0;
  const preference = (risk: Risk) => [
    ...assignments.filter((a) => filtered(a) && a.risks?.includes(risk)),
    ...assignments.filter((a) => !filtered(a)),
  ];
  const blocks: Array<{ ceiling: Risk; list: RoleAssignment[] }> = [];
  RISK_LEVELS.forEach((risk, i) => {
    const list = preference(risk);
    const next = RISK_LEVELS[i + 1];
    // A preference the next risk shares is written once, with the higher ceiling.
    if (next !== undefined && sameList(list, preference(next))) return;
    blocks.push({ ceiling: risk, list });
  });
  return blocks.flatMap(({ ceiling, list }) =>
    list.map((a) => ({
      runtime: a.runtime,
      model: a.model ?? tierModel(runtimes, a),
      effort: a.effort,
      riskCeiling: ceiling,
      tier: a.tier,
    })),
  );
}

function tierModel(runtimes: Runtimes, a: RoleAssignment): string {
  const model: unknown = runtimes[a.runtime]?.tiers?.[a.tier];
  if (typeof model !== "string")
    throw new Error(`runtime "${a.runtime}" has no model for its ${a.tier} tier`);
  return model;
}

function sameList(a: RoleAssignment[], b: RoleAssignment[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function newId(w: Wanted, taken: Set<string>): string {
  const base = [w.runtime, w.model, w.effort, w.riskCeiling === "high" ? undefined : `to-${w.riskCeiling}`]
    .filter((x): x is string => x !== undefined)
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "");
  let id = base || "ai";
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/**
 * Give a role to the AIs it wants, in order, reusing the list's entries where the order allows: an entry already in
 * the list after the previous one is shared; otherwise a new entry goes right after the previous one. The order of
 * every other role is untouched, since a new entry only plays this role.
 */
function addRole(list: AiEntry[], role: Role, wanted: Wanted[]): AiEntry[] {
  const out = [...list];
  const taken = new Set(out.map((e) => e.id));
  let previous = -1;
  const seen = new Set<string>();
  for (const w of wanted) {
    const key = keyOf(w);
    // Repeated: its first place already wins.
    if (seen.has(key)) continue;
    seen.add(key);
    const at = out.findIndex((e, i) => i > previous && keyOf(e) === key);
    if (at >= 0) {
      const entry = out[at] as AiEntry;
      if (!entry.roles.includes(role)) out[at] = { ...entry, roles: [...entry.roles, role] };
      previous = at;
      continue;
    }
    const entry: AiEntry = {
      id: newId(w, taken),
      runtime: w.runtime,
      model: w.model,
      ...RUNTIME_TRAITS[w.runtime],
      capabilities: { ...HARNESS_CAPABILITIES },
      roles: [role],
      riskCeiling: w.riskCeiling,
      ...(w.effort ? { effort: w.effort } : {}),
      ...(w.tier ? { tier: w.tier } : {}),
    };
    out.splice(previous + 1, 0, entry);
    previous += 1;
  }
  return out;
}

/**
 * The old `roles` matrix (before ADR 0031) as the ordered AI list its conversion wrote; settings/matrix.ts turns that
 * list into rows of the routing matrix (ADR 0056).
 *
 * Replace the roles an old matrix sets with its assignments: those roles leave every entry (an entry left with no
 * role goes), then each role is given to the AIs its assignments name.
 */
export function applyMatrix(list: AiEntry[], matrix: Matrix, runtimes: Runtimes): AiEntry[] {
  const roles = ROLES.filter((r) => matrix[r] !== undefined);
  let out = list.flatMap((e) => {
    if (!e.roles.some((r) => roles.includes(r))) return [e];
    const kept = e.roles.filter((r) => !roles.includes(r));
    return kept.length > 0 ? [{ ...e, roles: kept }] : [];
  });
  for (const role of roles) out = addRole(out, role, wantedFor(matrix[role] ?? [], runtimes));
  return out;
}

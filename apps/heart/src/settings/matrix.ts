import {
  type AiEntry,
  chainFor,
  LegacyAiEntry,
  RISK_LEVELS,
  type Risk,
  ROLES,
  type Role,
  RoleAssignment,
  type RoutingChain,
  type RoutingMatrix,
  type RoutingRow,
  type Settings,
  withinCeiling,
} from "@boros/shared";
import { z } from "zod";
import { applyMatrix } from "./ai-list";
import { deepMerge } from "./merge";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isLegacy = (v: unknown): boolean => isObject(v) && ("roles" in v || "riskCeiling" in v);

const RolesMatrix = z.record(z.string(), z.array(RoleAssignment));

/** The catalogue entry of a legacy one: the same AI without its roles and ceiling. */
function strip(e: LegacyAiEntry | AiEntry): AiEntry {
  const { roles: _roles, riskCeiling: _ceiling, ...entry } = e as LegacyAiEntry;
  return entry;
}

/** Ids once each, the first place kept: a repeated link can never be picked. */
const unique = (chain: string[]): RoutingChain => [...new Set(chain)];

/**
 * A role's chain at a risk (null: any risk) from an ordered list (ADR 0031): the list's entries that play the role
 * and are trusted with the risk, in list order. Entries of the current shape (no roles) keep their place in the
 * base chain; each legacy entry goes before the first of them that comes after it in the list.
 */
function chainOf(
  list: Array<LegacyAiEntry | AiEntry>,
  role: Role,
  risk: Risk | null,
  base: RoutingChain,
): RoutingChain {
  const index = new Map(list.map((e, i) => [e.id, i]));
  const current = base.filter((id) => {
    const e = list[index.get(id) ?? -1];
    return e !== undefined && !isLegacy(e);
  });
  const out = [...current];
  list.forEach((e, i) => {
    if (!isLegacy(e)) return;
    const l = e as LegacyAiEntry;
    if (!l.roles.includes(role) || !withinCeiling(l.riskCeiling, risk)) return;
    const at = out.findIndex((id) => current.includes(id) && (index.get(id) ?? -1) > i);
    if (at < 0) out.push(e.id);
    else out.splice(at, 0, e.id);
  });
  return unique(out);
}

const sameChain = (a: RoutingChain, b: RoutingChain) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** A role's row from an ordered list: the row default is the chain for any risk; a cell is set where it differs. */
function rowOf(list: Array<LegacyAiEntry | AiEntry>, role: Role, base: RoutingRow | undefined): RoutingRow {
  const chain = (risk: Risk | null) => chainOf(list, role, risk, base ? chainFor(base, risk).chain : []);
  const def = chain(null);
  const cell = (risk: Risk) => {
    const c = chain(risk);
    return sameChain(c, def) ? null : c;
  };
  return {
    default: def,
    low: cell("low"),
    medium: cell("medium"),
    high: cell("high"),
    // The AI list sent every review to another family when it could: the review row keeps doing so.
    alternateFamily: base?.alternateFamily ?? role === "chew",
  };
}

/**
 * Roles added after settings files could already name their own AI list (HEART-112): a file that predates one has no
 * row for it, and its list may lack the role's AIs. Such a file takes the defaults' row and those AIs.
 */
export const NEW_ROLES: readonly Role[] = ["rescue", "scope", "operator"];

/** Whether no entry of an older list plays the role: the list predates it. */
const unplayed = (list: Array<LegacyAiEntry | AiEntry>, role: Role) =>
  NEW_ROLES.includes(role) && !list.some((e) => isLegacy(e) && (e as LegacyAiEntry).roles.includes(role));

/** The matrix of an ordered list, for the given roles; the other roles keep the base's rows. */
function matrixOf(
  list: Array<LegacyAiEntry | AiEntry>,
  roles: readonly Role[],
  base: RoutingMatrix | undefined,
): RoutingMatrix {
  const out: Partial<RoutingMatrix> = { ...base };
  for (const role of roles) {
    const kept = base?.[role];
    out[role] = kept && unplayed(list, role) ? kept : rowOf(list, role, kept);
  }
  return out as RoutingMatrix;
}

/** Every AI a row names, at any risk. */
const rowAis = (row: RoutingRow): string[] => [
  ...row.default,
  ...(row.low ?? []),
  ...(row.medium ?? []),
  ...(row.high ?? []),
];

/**
 * A catalogue completed with the base's AIs that the new roles' rows name and it lacks, for the rows the file does not
 * set itself (HEART-112): an older file's AI list then still holds every AI its matrix names.
 */
function withNewRoleAis(
  catalogue: AiEntry[],
  matrix: RoutingMatrix | undefined,
  setRows: Record<string, unknown>,
  base: Base,
): AiEntry[] {
  if (!base || !matrix) return catalogue;
  const out = [...catalogue];
  for (const role of NEW_ROLES) {
    const row = matrix[role];
    if (!row || setRows[role] !== undefined) continue;
    for (const id of rowAis(row)) {
      if (out.some((e) => e.id === id)) continue;
      const entry = base.ais.find((e) => e.id === id);
      if (entry) out.push(entry);
    }
  }
  return out;
}

/** Add AIs to a catalogue, reusing an entry identical but for its id; returns the id each one got. */
function addToCatalogue(
  catalogue: AiEntry[],
  entries: AiEntry[],
): { catalogue: AiEntry[]; ids: Map<string, string> } {
  const out = [...catalogue];
  const ids = new Map<string, string>();
  const content = (e: AiEntry) => {
    const { id: _id, ...rest } = e;
    return JSON.stringify(rest, Object.keys(rest).sort());
  };
  for (const e of entries) {
    const same = out.find((c) => content(c) === content(e));
    if (same) {
      ids.set(e.id, same.id);
      continue;
    }
    let id = e.id;
    for (let n = 2; out.some((c) => c.id === id); n++) id = `${e.id}-${n}`;
    out.push({ ...e, id });
    ids.set(e.id, id);
  }
  return { catalogue: out, ids };
}

type Base = Pick<Settings, "ais" | "runtimes" | "routing"> | null;

/**
 * Settings (a whole file, a user's override or a patch) written for the ordered AI list (ADR 0031) or the older
 * `roles` matrix, brought to the catalogue and the routing matrix (ADR 0056). `base` is what a patch or an override
 * applies to; null for a whole file. Every role and risk then resolves to the same AI as before. Anything else is
 * returned unchanged.
 */
export function migrateRouting(raw: unknown, base: Base, cooldownMinutes = 30): unknown {
  if (!isObject(raw)) return raw;
  const legacyList = Array.isArray(raw.ais) && raw.ais.some(isLegacy);
  const routingIn = isObject(raw.routing) ? raw.routing : {};
  const setRows = isObject(routingIn.matrix) ? routingIn.matrix : {};
  if (!legacyList && raw.roles === undefined) {
    // A list of today's shape written before a new role: it gets that role's AIs (its row comes from the base).
    if (!Array.isArray(raw.ais) || !base) return raw;
    const ais = raw.ais as AiEntry[];
    const completed = withNewRoleAis(ais, base.routing.matrix, setRows, base);
    return completed.length === ais.length ? raw : { ...raw, ais: completed };
  }
  const { roles, ...rest } = raw;
  let catalogue: AiEntry[] = base?.ais ?? [];
  let matrix: RoutingMatrix | undefined = base?.routing.matrix;

  if (legacyList) {
    const list = z
      .array(z.union([LegacyAiEntry, z.looseObject({ id: z.string() })]))
      .parse(rest.ais) as Array<LegacyAiEntry | AiEntry>;
    matrix = matrixOf(list, ROLES, matrix);
    catalogue = list.map(strip);
  } else if (Array.isArray(rest.ais)) {
    catalogue = rest.ais as AiEntry[];
  }

  if (roles !== undefined) {
    // The old matrix's roles, as the ordered list its conversion wrote, then as rows of the matrix.
    const old = RolesMatrix.parse(roles) as Partial<Record<Role, RoleAssignment[]>>;
    const runtimes = deepMerge<Settings["runtimes"]>(
      base?.runtimes ?? ({} as Settings["runtimes"]),
      rest.runtimes,
    );
    const list = applyMatrix([], old, runtimes);
    const added = addToCatalogue(catalogue, list.map(strip));
    catalogue = added.catalogue;
    const renamed = list.map((e) => ({ ...e, id: added.ids.get(e.id) ?? e.id }));
    matrix = matrixOf(
      renamed,
      ROLES.filter((r) => old[r] !== undefined),
      matrix,
    );
  }

  catalogue = withNewRoleAis(catalogue, matrix, setRows, base);
  const routing = isObject(rest.routing) ? rest.routing : {};
  const out: Record<string, unknown> = {
    ...rest,
    ais: catalogue,
    routing: {
      ...(base === null && routing.cooldownMinutes === undefined ? { cooldownMinutes } : {}),
      ...routing,
      matrix,
    },
  };
  return out;
}

/** The risks of a row, its default first, as the store's checks and the conversion walk them. */
export const ROW_RISKS: ReadonlyArray<Risk | null> = [null, ...RISK_LEVELS];

import {
  BacklogLane,
  CARD_PRIORITIES,
  CARD_STATUSES,
  CARD_TYPES,
  Card,
  CardPriority,
  CardRank,
  CardSpec,
  type CardStatus,
  CardType,
  isLegacyCardId,
  issueCardId,
  NO_TOKEN_BUDGET,
  normalizeCardPriority,
  type PriorityFields,
  RISK_LEVELS,
  Risk,
} from "@boros/shared";
import YAML from "yaml";
import { type SpecSource, specDraft } from "../specs/source";

const FENCE = "boros-card";
const DESCRIPTION = "## Description";
const ACCEPTANCE = "## Acceptance criteria";

/** The single-select fields of a project's board (ADR 0037; Card type and Risk, ADR 0074 and 0075: GitHub reserves the name "Type") and their options. */
export const BOARD_FIELDS = {
  status: { name: "Card status", options: [...CARD_STATUSES] },
  priority: { name: "Priority", options: [...CARD_PRIORITIES] },
  lane: { name: "Lane", options: [...BacklogLane.options] },
  // Set for spec-backed cards only (ADR 0074): their issue has no block to hold type and risk.
  type: { name: "Card type", options: [...CARD_TYPES] },
  risk: { name: "Risk", options: [...RISK_LEVELS] },
} as const;

export type BoardFieldKey = keyof typeof BOARD_FIELDS;

/**
 * A card's values on the board; `null` clears the field. Type and risk are set only for spec-backed cards: a missing
 * key leaves the field as it is.
 */
export type BoardValues = Record<"status" | "priority" | "lane", string | null> &
  Partial<Record<"type" | "risk", string | null>>;

/** Label prefixes boros used before native fields (ADR 0037); `priority:critical` is the only priority label. */
const LABEL_PREFIXES = ["status:", "type:", "risk:", "version:", "backlog:"];

export function isBorosLabel(name: string): boolean {
  return name === "priority:critical" || LABEL_PREFIXES.some((p) => name.startsWith(p));
}

/**
 * How a card is stored. `labels`: the body holds every field and labels mirror them (projects not migrated, or a
 * token without the project scope). `native`: status, priority and lane on the board, the version as the milestone,
 * dependencies as GitHub issue dependencies; the body keeps only what has no native place.
 */
export type IssueMode = { kind: "labels" } | { kind: "native"; unresolvedDeps: string[] };

/** Issue body = a machine-readable block + human-readable sections. GitHub stays the source of truth. */
export function cardToIssue(
  card: Card,
  mode: IssueMode = { kind: "labels" },
): { title: string; body: string; labels: string[] } {
  const native = mode.kind === "native";
  if (card.spec) return specIssue(card, card.spec, native);
  const { priority, rank } = normalizeCardPriority(card);
  // A card read under its issue reference keeps its old id in the block, and in the title while it is named by it (HEART-140): a release before
  // ADR 0035 still finds it there after a rollback, and the next read finds its alias. A card that is its issue has
  // no other id, so neither holds one (boros#850).
  const old = oldIdOf(card);
  const meta = {
    ...(old !== null ? { id: old } : {}),
    project: card.project,
    repo: card.repo,
    type: card.type,
    risk: card.risk,
    // Native: the priority lives on the board; the rank has no native place.
    ...(native ? {} : { version: card.version, priority, priorityCritical: priority === "critical" }),
    ...(rank !== null ? { rank } : {}),
    skills: card.skills,
    // Native: only the dependencies that have no issue to point to yet.
    ...(native
      ? mode.unresolvedDeps.length > 0
        ? { dependsOn: mode.unresolvedDeps }
        : {}
      : { dependsOn: card.dependsOn }),
    consumes: card.consumes,
    produces: card.produces,
    writeScope: card.writeScope,
    ...(card.references.length > 0 ? { references: card.references } : {}),
    ...(card.modelOverride ? { modelOverride: card.modelOverride } : {}),
    tokenBudget: card.tokenBudget,
    ...(card.backlog && !native ? { backlog: card.backlog } : {}),
    createdAt: card.createdAt,
  };
  const body = [
    `\`\`\`${FENCE}\n${YAML.stringify(meta).trim()}\n\`\`\``,
    ...(card.description ? [DESCRIPTION, card.description.trim(), ""] : []),
    ...(card.acceptance.length > 0 ? [ACCEPTANCE, ...card.acceptance.map((a) => `- ${a}`)] : []),
  ].join("\n");
  // The title keeps the prefix only for a card still named by its old id: one read under its issue reference
  // (alias set) is titled by its own title and keeps the old id in the block only (boros#1595).
  const title = old !== null && card.alias === undefined ? `${old} ${card.title}` : card.title;
  return { title, body, labels: native ? [] : labelsFor(card) };
}

/**
 * A spec-backed card's issue (ADR 0036): the line naming its spec folder and phase, then the human-readable sections.
 * No block: type, risk, version, priority and lane live in GitHub's native fields (ADR 0037), or in labels while the
 * project is not on a board; write scope, dependencies and acceptance in the spec; no token budget (principle 11).
 */
function specIssue(
  card: Card,
  spec: CardSpec,
  native: boolean,
): { title: string; body: string; labels: string[] } {
  const body = [
    specLine(spec),
    "",
    ...(card.description ? [DESCRIPTION, card.description.trim(), ""] : []),
    ...(card.acceptance.length > 0 ? [ACCEPTANCE, ...card.acceptance.map((a) => `- ${a}`)] : []),
  ]
    .join("\n")
    .trim();
  return { title: card.title, body, labels: native ? [] : labelsFor(card) };
}

/** The first line of a spec-backed card's issue: `Spec: \`specs/001-albums\`, phase \`US1\``. */
export function specLine(spec: CardSpec): string {
  return `Spec: \`${spec.dir}\`, phase \`${spec.phase}\``;
}

/** The spec folder and phase an issue body names on a line of its own; null when it names none. */
export function specOfBody(body: string): CardSpec | null {
  const m = /^Spec: `([^`\n]+)`, phase `([^`\n]+)`$/m.exec(body);
  if (!m) return null;
  const parsed = CardSpec.safeParse({ dir: m[1], phase: m[2] });
  return parsed.success ? parsed.data : null;
}

/** The id a card's issue block holds: its old `AREA-N` id when it has one, its own id otherwise. */
export function storedId(card: Pick<Card, "id" | "alias">): string {
  return card.alias ?? card.id;
}

/**
 * The old `AREA-N` id a card's issue keeps in its title and block; null for a card that is its issue (its id is
 * `<repo>#<number>`, or it is being created with `issueIdentity`, boros#850).
 */
export function oldIdOf(card: Pick<Card, "id" | "alias" | "issueIdentity">): string | null {
  if (card.issueIdentity) return null;
  const stored = storedId(card);
  return isLegacyCardId(stored) ? stored : null;
}

/**
 * Whether an issue body holds a `boros-card` block without an id: the card is its issue, `<repo>#<number>`
 * (boros#850). A block that is not valid YAML holds no card.
 */
export function isIssueBlock(body: string): boolean {
  const block = blockOf(body);
  if (block === null) return false;
  try {
    const meta: unknown = YAML.parse(block);
    return typeof meta === "object" && meta !== null && !("id" in meta);
  } catch {
    // Not a card: legacyCard reports why when the issue is listed.
    return false;
  }
}

/** The YAML inside an issue body's `boros-card` block, or null. */
function blockOf(body: string): string | null {
  return new RegExp(`\`\`\`${FENCE}\\n([\\s\\S]*?)\\n\`\`\``).exec(body)?.[1] ?? null;
}

export function labelsFor(
  card: Pick<Card, "status" | "type" | "risk" | "version" | "backlog"> & Partial<PriorityFields>,
): string[] {
  const labels = [
    `status:${card.status}`,
    `type:${card.type}`,
    `risk:${card.risk}`,
    `version:${card.version}`,
  ];
  if (normalizeCardPriority(card).priority === "critical") labels.push("priority:critical");
  // The lane label only while the card is in the backlog: a promoted card loses it.
  if (card.status === "backlog" && card.backlog) labels.push(`backlog:${card.backlog}`);
  return labels;
}

/** The board values of a card: the lane only while it is in the backlog. */
export function boardValuesFor(
  card: Pick<Card, "status" | "backlog"> &
    Partial<PriorityFields> &
    Partial<Pick<Card, "spec" | "type" | "risk">>,
): BoardValues {
  return {
    status: card.status,
    priority: normalizeCardPriority(card).priority,
    lane: card.status === "backlog" && card.backlog ? card.backlog : null,
    ...(card.spec ? { type: card.type ?? null, risk: card.risk ?? null } : {}),
  };
}

/**
 * The status a closed card's board field must be given when it holds another one (FIX-131): the closing reason wins
 * over the board (ADR 0037), so a board left at `ready` or `in_progress` follows the issue to done or cancelled. Null
 * when the card is open, the board agrees, or the issue has no board status to correct.
 */
export function closedBoardDrift(
  card: Pick<Card, "status">,
  board: Partial<Record<BoardFieldKey, string>> | undefined,
): "done" | "cancelled" | null {
  if (card.status !== "done" && card.status !== "cancelled") return null;
  const current = board?.status;
  if (current === undefined || current === card.status) return null;
  return card.status;
}

/** Done closes as completed, cancelled as not planned; every other status keeps the issue open. */
export function issueStateFor(status: CardStatus): {
  state: "open" | "closed";
  stateReason: "completed" | "not_planned" | null;
} {
  if (status === "done") return { state: "closed", stateReason: "completed" };
  if (status === "cancelled") return { state: "closed", stateReason: "not_planned" };
  return { state: "open", stateReason: null };
}

/** The organization issue type of a card type: fix → Bug, feat → Feature, anything else → Task. */
export function issueTypeFor(type: CardType): "Bug" | "Feature" | "Task" {
  if (type === "fix") return "Bug";
  if (type === "feat") return "Feature";
  return "Task";
}

/** The card id an issue title starts with (`WEB-12 Password reset` → `WEB-12`). */
export function cardIdOfTitle(title: string): string | null {
  const id = /^([A-Z][A-Z0-9]*-\d+)\s/.exec(title)?.[1];
  return id ?? null;
}

/**
 * The old id an issue stores: the one its title starts with, or else the `id` of its block (a card read under its issue
 * reference is titled by its own title and keeps the old id in the block only, boros#1595). Null for a card that is
 * its issue.
 */
export function storedIdOfIssue(title: string, body: string): string | null {
  const fromTitle = cardIdOfTitle(title);
  if (fromTitle) return fromTitle;
  const block = blockOf(body);
  if (block === null) return null;
  try {
    const meta: unknown = YAML.parse(block);
    const id = typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>).id : undefined;
    return typeof id === "string" && isLegacyCardId(id) ? id : null;
  } catch {
    return null;
  }
}

export interface IssueInput {
  number: number;
  html_url: string;
  title: string;
  body?: string | null;
  state: string;
  /** Why a closed issue was closed: `completed`, `not_planned`… */
  state_reason?: string | null;
  labels: Array<string | { name?: string | null }>;
  /** The milestone's title. */
  milestone?: string | null;
  /** The card's values on the project's board, by field; absent when the board was not read. */
  board?: Partial<Record<BoardFieldKey, string>>;
  /** Ids of the cards this one is blocked by (native issue dependencies). */
  blockedBy?: string[];
  /** When the issue was opened (ISO 8601): a spec-backed card's creation time. */
  created_at?: string | null;
  /**
   * Where the issue was listed: the project's slug and the repository's name in it. A spec-backed issue names neither
   * (no block), so it is read only with them.
   */
  where?: { project: string; repo: string };
  /** The card ids of the other phases of the same spec, by phase: a spec dependency names a phase. */
  specPhases?: Record<string, string>;
}

/** How a card is read. `issueIds`: under its issue reference (ADR 0035), the old `AREA-N` id as its alias. */
export interface ReadOptions {
  issueIds?: boolean;
  /** The specs merged on each repository's default branch; without it, only closed and backlog spec cards read. */
  specs?: SpecSource;
}

/**
 * The id a card is read under: with `issueIds`, its issue reference `<repo>#<number>` (`repo` is the card's repository
 * name in the project) and its block's old id as alias; otherwise the block's id as it is.
 */
export function readIds(
  blockId: string,
  repo: string,
  number: number,
  { issueIds = false }: ReadOptions = {},
): { id: string; alias?: string } {
  if (!issueIds || !isLegacyCardId(blockId)) return { id: blockId };
  return { id: issueCardId(repo, number), alias: blockId };
}

/**
 * A spec dependency whose phase has no issue yet: it names no card, so the card waits for it (`no such card`) until
 * that phase's issue exists.
 */
export function pendingPhase(spec: CardSpec, phase: string): string {
  return `${spec.dir}#${phase}`;
}

/**
 * The card an issue holds: a legacy issue's `boros-card` block, or a spec-backed issue's spec line (ADR 0036). Null
 * when the issue is not a card, or is an open card that could not run (no write scope).
 */
export function issueToCard(issue: IssueInput, options: ReadOptions = {}): Card | null {
  return readIssue(issue, options)?.card ?? null;
}

/**
 * Why an open issue that holds a card (a `boros-card` block or a spec line) does not become one: one line per failing
 * field, with its allowed values. Null when the issue is no card, is closed, or reads as a card.
 */
export function issueProblems(issue: IssueInput, options: ReadOptions = {}): string[] | null {
  if (issue.state === "closed") return null;
  const read = readIssue(issue, options);
  return read && !read.card && read.problems.length > 0 ? read.problems : null;
}

/** What reading an issue gave: the card, or why there is none (empty when the issue is not a card for another reason). */
interface Read {
  card: Card | null;
  problems: string[];
}

function readIssue(issue: IssueInput, options: ReadOptions): Read | null {
  const block = blockOf(issue.body ?? "");
  if (block) return legacyCard(issue, block, options);
  const spec = specOfBody(issue.body ?? "");
  return spec ? specCard(issue, spec, options) : null;
}

const ALLOWED: Record<string, readonly string[]> = {
  type: CARD_TYPES,
  risk: RISK_LEVELS,
  status: CARD_STATUSES,
  priority: CARD_PRIORITIES,
};

/** One line per failing field of a card that did not parse. */
function describeFailure(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string[] {
  return error.issues.map((i) => {
    const field = i.path.map(String).join(".") || "(block)";
    const allowed = ALLOWED[field];
    if (allowed) return `${field}: must be one of ${allowed.join(", ")}`;
    if (field === "version") return "version: missing; set the issue's milestone (or a `version:` label)";
    return `${field}: ${i.message}`;
  });
}

/** The card, or why an open runnable card has none. */
function finish(parsed: ReturnType<typeof Card.safeParse>, inBacklog: boolean, closed: boolean): Read {
  if (!parsed.success) return { card: null, problems: describeFailure(parsed.error) };
  const card = runnableOrNull(parsed.data, inBacklog, closed);
  if (card) return { card, problems: [] };
  return {
    card: null,
    problems: ["writeScope: a card that can run needs at least one path in its write scope"],
  };
}

/** What legacy and spec-backed issues read alike: status, lane, priority and the human-readable sections. */
function commonFields(issue: IssueInput, meta: Record<string, unknown>) {
  const labelNames = issue.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")));
  const label = (prefix: string) => labelNames.find((l) => l.startsWith(prefix))?.slice(prefix.length);
  const boardStatus = asStatus(issue.board?.status);
  const labelStatus = asStatus(label("status:"));
  const body = issue.body ?? "";
  const acceptance =
    body
      .split(ACCEPTANCE)[1]
      ?.split("\n")
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2).trim()) ?? [];
  const description = body.split(DESCRIPTION)[1]?.split(ACCEPTANCE)[0]?.trim();
  const status: CardStatus =
    issue.state === "closed"
      ? issue.state_reason === "not_planned" || labelStatus === "cancelled" || boardStatus === "cancelled"
        ? "cancelled"
        : "done"
      : (openStatus(boardStatus) ?? openStatus(labelStatus) ?? "ready");
  const inBacklog = status === "backlog";
  // A closed card never runs again: a backlog card cancelled before promotion has no write scope, yet it must stay
  // listed so its id is never reused.
  const closed = status === "cancelled" || status === "done";
  const lane = BacklogLane.safeParse(issue.board?.lane ?? meta.backlog ?? label("backlog:"));
  const priority = issuePriority(issue.board?.priority, labelNames, meta);
  return {
    label,
    status,
    inBacklog,
    closed,
    acceptance,
    description: description || undefined,
    backlog: inBacklog ? (lane.success ? lane.data : "near-term") : undefined,
    priority,
    priorityCritical: priority === "critical",
  };
}

/** Acceptance as stored: a card that can run always has some. */
function acceptanceOf(found: string[], runnable: boolean): string[] {
  return found.length > 0 ? found : runnable ? ["(see issue)"] : [];
}

/** Only backlog and closed cards may lack a write scope: anything else could not be run. */
function runnableOrNull(card: Card, inBacklog: boolean, closed: boolean): Card | null {
  return !inBacklog && !closed && card.writeScope.length === 0 ? null : card;
}

function legacyCard(issue: IssueInput, block: string, options: ReadOptions): Read {
  let parsedMeta: unknown;
  try {
    parsedMeta = YAML.parse(block);
  } catch (e) {
    return {
      card: null,
      problems: [`(block): the boros-card block is not valid YAML (${(e as Error).message.split("\n")[0]})`],
    };
  }
  if (typeof parsedMeta !== "object" || parsedMeta === null)
    return { card: null, problems: ["(block): the boros-card block must be a YAML map"] };
  const meta = parsedMeta as Record<string, unknown>;
  const c = commonFields(issue, meta);
  const id = String(meta.id ?? "");
  const repo = String(meta.repo ?? "");
  // A block without an id is a card that is its issue (boros#850).
  const ids =
    meta.id === undefined
      ? { id: issueCardId(repo, issue.number) }
      : readIds(id, repo, issue.number, options);
  const rank = CardRank.safeParse(meta.rank ?? null);
  const metaDeps = Array.isArray(meta.dependsOn) ? meta.dependsOn.map(String) : [];
  const dependsOn = [...new Set([...(issue.blockedBy ?? []), ...metaDeps])];
  const parsed = Card.safeParse({
    ...meta,
    ...ids,
    version: issue.milestone ?? c.label("version:") ?? meta.version,
    priority: c.priority,
    rank: rank.success ? rank.data : null,
    priorityCritical: c.priorityCritical,
    dependsOn,
    title: id && issue.title.startsWith(`${id} `) ? issue.title.slice(id.length + 1) : issue.title,
    status: c.status,
    acceptance: acceptanceOf(c.acceptance, !c.inBacklog && !c.closed),
    ...(c.description ? { description: c.description } : {}),
    backlog: c.backlog,
    issue: { number: issue.number, url: issue.html_url },
  });
  return finish(parsed, c.inBacklog, c.closed);
}

/**
 * A spec-backed card (ADR 0036): its id is its issue; type, risk, version, priority and lane come from GitHub's native
 * fields (labels while the project is not on a board); write scope, dependencies, acceptance, skills and references
 * from its phase of the spec merged on the default branch. A field cleared on GitHub reads as `feat` and `high` risk,
 * the cautious default.
 */
function specCard(issue: IssueInput, spec: CardSpec, options: ReadOptions): Read {
  if (!issue.where) return { card: null, problems: [] };
  const { project, repo } = issue.where;
  const c = commonFields(issue, {});
  const type = CardType.safeParse(issue.board?.type ?? c.label("type:"));
  const risk = Risk.safeParse(issue.board?.risk ?? c.label("risk:"));
  const draft = options.specs ? specDraft(options.specs, repo, spec.dir, spec.phase) : null;
  const phaseDeps = (draft?.dependsOn ?? []).map(
    (phase) => issue.specPhases?.[phase] ?? pendingPhase(spec, phase),
  );
  const parsed = Card.safeParse({
    id: issueCardId(repo, issue.number),
    title: issue.title,
    project,
    repo,
    type: type.success ? type.data : "feat",
    risk: risk.success ? risk.data : "high",
    status: c.status,
    version: issue.milestone ?? c.label("version:"),
    priority: c.priority,
    rank: null,
    priorityCritical: c.priorityCritical,
    skills: draft?.skills ?? [],
    dependsOn: [...new Set([...phaseDeps, ...(issue.blockedBy ?? [])])],
    consumes: [],
    produces: [],
    writeScope: draft?.writeScope ?? [],
    tokenBudget: NO_TOKEN_BUDGET,
    acceptance: acceptanceOf(
      draft && draft.acceptance.length > 0 ? draft.acceptance : c.acceptance,
      !c.inBacklog && !c.closed,
    ),
    ...(c.description ? { description: c.description } : {}),
    backlog: c.backlog,
    createdAt: issue.created_at ?? "",
    references: draft?.references ?? [],
    spec,
    issue: { number: issue.number, url: issue.html_url },
  });
  return finish(parsed, c.inBacklog, c.closed);
}

/**
 * The board's value when it is a known priority; otherwise what the issue's labels or block say. Issues written before
 * priority levels read as critical from the `priority:critical` label or `priorityCritical: true`; any other or
 * missing value reads as normal.
 */
function issuePriority(
  board: string | undefined,
  labelNames: string[],
  meta: Record<string, unknown>,
): CardPriority {
  const onBoard = CardPriority.safeParse(board);
  if (onBoard.success) return onBoard.data;
  if (labelNames.includes("priority:critical") || meta.priorityCritical === true) return "critical";
  const inBlock = CardPriority.safeParse(meta.priority);
  return inBlock.success ? inBlock.data : "normal";
}

function asStatus(value: string | undefined): CardStatus | undefined {
  return CARD_STATUSES.find((s) => s === value);
}

/** An open issue cannot be done or cancelled: a stale value is ignored. */
function openStatus(s: CardStatus | undefined): CardStatus | undefined {
  return s === "done" || s === "cancelled" ? undefined : s;
}

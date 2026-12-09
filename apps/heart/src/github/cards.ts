import {
  BacklogLane,
  CARD_STATUSES,
  Card,
  type CardStatus,
  type CardType,
  isLegacyCardId,
  issueCardId,
} from "@boros/shared";
import YAML from "yaml";

const FENCE = "boros-card";
const DESCRIPTION = "## Description";
const ACCEPTANCE = "## Acceptance criteria";

/** The single-select fields of a project's board (ADR 0037) and their options. */
export const BOARD_FIELDS = {
  status: { name: "Card status", options: [...CARD_STATUSES] },
  priority: { name: "Priority", options: ["critical", "normal"] },
  lane: { name: "Lane", options: [...BacklogLane.options] },
} as const;

export type BoardFieldKey = keyof typeof BOARD_FIELDS;

/** A card's values on the board; `null` clears the field. */
export type BoardValues = Record<BoardFieldKey, string | null>;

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
  // A card is its issue (ADR 0035): only an old card keeps its old id, as an alias, in the block.
  const alias = legacyIdOf(card);
  const meta = {
    ...(alias ? { id: alias } : {}),
    project: card.project,
    repo: card.repo,
    type: card.type,
    risk: card.risk,
    ...(native ? {} : { version: card.version, priorityCritical: card.priorityCritical }),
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
    tokenBudget: card.tokenBudget,
    ...(card.heartKind ? { heartKind: card.heartKind } : {}),
    ...(card.backlog && !native ? { backlog: card.backlog } : {}),
    createdAt: card.createdAt,
  };
  const body = [
    `\`\`\`${FENCE}\n${YAML.stringify(meta).trim()}\n\`\`\``,
    ...(card.description ? [DESCRIPTION, card.description.trim(), ""] : []),
    ...(card.acceptance.length > 0 ? [ACCEPTANCE, ...card.acceptance.map((a) => `- ${a}`)] : []),
  ].join("\n");
  return { title: card.title, body, labels: native ? [] : labelsFor(card) };
}

/** The old `AREA-N` id of a card created before ADR 0035, if it has one. */
export function legacyIdOf(card: Pick<Card, "id" | "alias">): string | undefined {
  return card.alias ?? (isLegacyCardId(card.id) ? card.id : undefined);
}

export function labelsFor(
  card: Pick<Card, "status" | "type" | "risk" | "version" | "priorityCritical" | "backlog">,
): string[] {
  const labels = [
    `status:${card.status}`,
    `type:${card.type}`,
    `risk:${card.risk}`,
    `version:${card.version}`,
  ];
  if (card.priorityCritical) labels.push("priority:critical");
  // The lane label only while the card is in the backlog: a promoted card loses it.
  if (card.status === "backlog" && card.backlog) labels.push(`backlog:${card.backlog}`);
  return labels;
}

/** The board values of a card: the lane only while it is in the backlog. */
export function boardValuesFor(card: Pick<Card, "status" | "priorityCritical" | "backlog">): BoardValues {
  return {
    status: card.status,
    priority: card.priorityCritical ? "critical" : "normal",
    lane: card.status === "backlog" && card.backlog ? card.backlog : null,
  };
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

/** The old id an issue's card block holds (ADR 0035: an alias of the card), if any. */
export function legacyIdOfBody(body: string): string | null {
  const block = new RegExp(`\`\`\`${FENCE}\\n([\\s\\S]*?)\\n\`\`\``).exec(body)?.[1];
  const id = block ? /^id: "?([A-Z][A-Z0-9]*-\d+)"?$/m.exec(block)?.[1] : undefined;
  return id ?? null;
}

export interface IssueInput {
  number: number;
  /** The name of the project's repository the issue is in; the card block's `repo` without it. */
  repo?: string;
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
}

const PRIORITY = new Set(["critical", "normal"]);

export function issueToCard(issue: IssueInput): Card | null {
  const match = new RegExp(`\`\`\`${FENCE}\\n([\\s\\S]*?)\\n\`\`\``).exec(issue.body ?? "");
  if (!match?.[1]) return null;
  const parsedMeta: unknown = YAML.parse(match[1]);
  if (typeof parsedMeta !== "object" || parsedMeta === null) return null;
  const meta = parsedMeta as Record<string, unknown>;
  const labelNames = issue.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")));
  const label = (prefix: string) => labelNames.find((l) => l.startsWith(prefix))?.slice(prefix.length);
  const boardStatus = asStatus(issue.board?.status);
  const labelStatus = asStatus(label("status:"));
  const body = issue.body ?? "";
  const acceptance = body
    .split(ACCEPTANCE)[1]
    ?.split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim());
  const description = body.split(DESCRIPTION)[1]?.split(ACCEPTANCE)[0]?.trim();
  // The card is its issue; an old id in the block is an alias that still names it.
  const alias = typeof meta.id === "string" && isLegacyCardId(meta.id) ? meta.id : undefined;
  const id = issueCardId(issue.repo ?? String(meta.repo ?? ""), issue.number);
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
  const boardPriority = issue.board?.priority;
  const priorityCritical =
    boardPriority && PRIORITY.has(boardPriority)
      ? boardPriority === "critical"
      : labelNames.includes("priority:critical") || meta.priorityCritical === true;
  const metaDeps = Array.isArray(meta.dependsOn) ? meta.dependsOn.map(String) : [];
  const dependsOn = [...new Set([...(issue.blockedBy ?? []), ...metaDeps])];
  const parsed = Card.safeParse({
    ...meta,
    version: issue.milestone ?? label("version:") ?? meta.version,
    priorityCritical,
    dependsOn,
    id,
    alias,
    title: alias && issue.title.startsWith(`${alias} `) ? issue.title.slice(alias.length + 1) : issue.title,
    status,
    acceptance: acceptance && acceptance.length > 0 ? acceptance : inBacklog || closed ? [] : ["(see issue)"],
    ...(description ? { description } : {}),
    backlog: inBacklog ? (lane.success ? lane.data : "near-term") : undefined,
    issue: { number: issue.number, url: issue.html_url },
  });
  if (!parsed.success) return null;
  // Only backlog and closed cards may lack a write scope: anything else could not be run.
  if (!inBacklog && !closed && parsed.data.writeScope.length === 0) return null;
  return parsed.data;
}

function asStatus(value: string | undefined): CardStatus | undefined {
  return CARD_STATUSES.find((s) => s === value);
}

/** An open issue cannot be done or cancelled: a stale value is ignored. */
function openStatus(s: CardStatus | undefined): CardStatus | undefined {
  return s === "done" || s === "cancelled" ? undefined : s;
}

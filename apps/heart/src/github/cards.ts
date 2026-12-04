import { BacklogLane, Card, type CardStatus } from "@boros/shared";
import YAML from "yaml";

const FENCE = "boros-card";
const DESCRIPTION = "## Description";
const ACCEPTANCE = "## Acceptance criteria";

/** Issue body = a machine-readable block + human-readable sections. GitHub stays the source of truth. */
export function cardToIssue(card: Card): { title: string; body: string; labels: string[] } {
  const meta = {
    id: card.id,
    project: card.project,
    repo: card.repo,
    type: card.type,
    risk: card.risk,
    version: card.version,
    priorityCritical: card.priorityCritical,
    skills: card.skills,
    dependsOn: card.dependsOn,
    consumes: card.consumes,
    produces: card.produces,
    writeScope: card.writeScope,
    ...(card.references.length > 0 ? { references: card.references } : {}),
    tokenBudget: card.tokenBudget,
    ...(card.backlog ? { backlog: card.backlog } : {}),
    createdAt: card.createdAt,
  };
  const body = [
    `\`\`\`${FENCE}\n${YAML.stringify(meta).trim()}\n\`\`\``,
    ...(card.description ? [DESCRIPTION, card.description.trim(), ""] : []),
    ...(card.acceptance.length > 0 ? [ACCEPTANCE, ...card.acceptance.map((a) => `- ${a}`)] : []),
  ].join("\n");
  return { title: `${card.id} ${card.title}`, body, labels: labelsFor(card) };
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

export function issueToCard(issue: {
  number: number;
  html_url: string;
  title: string;
  body?: string | null;
  state: string;
  labels: Array<string | { name?: string | null }>;
}): Card | null {
  const match = new RegExp(`\`\`\`${FENCE}\\n([\\s\\S]*?)\\n\`\`\``).exec(issue.body ?? "");
  if (!match?.[1]) return null;
  const meta = YAML.parse(match[1]) as Record<string, unknown>;
  const labelNames = issue.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")));
  const statusLabel = labelNames.find((l) => l.startsWith("status:"))?.slice(7) as CardStatus | undefined;
  const body = issue.body ?? "";
  const acceptance = body
    .split(ACCEPTANCE)[1]
    ?.split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim());
  const description = body.split(DESCRIPTION)[1]?.split(ACCEPTANCE)[0]?.trim();
  const id = String(meta.id ?? "");
  const status: CardStatus =
    issue.state === "closed"
      ? statusLabel === "cancelled"
        ? "cancelled"
        : "done"
      : (statusLabel ?? "ready");
  const inBacklog = status === "backlog";
  // A closed card never runs again: a backlog card cancelled before promotion has no write scope, yet it must stay
  // listed so its id is never reused.
  const closed = status === "cancelled" || status === "done";
  const laneLabel = labelNames.find((l) => l.startsWith("backlog:"))?.slice(8);
  const lane = BacklogLane.safeParse(meta.backlog ?? laneLabel);
  const parsed = Card.safeParse({
    ...meta,
    title: issue.title.startsWith(`${id} `) ? issue.title.slice(id.length + 1) : issue.title,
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

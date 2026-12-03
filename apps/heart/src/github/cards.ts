import { Card, type CardStatus } from "@boros/shared";
import YAML from "yaml";

const FENCE = "boros-card";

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
    createdAt: card.createdAt,
  };
  const body = [
    `\`\`\`${FENCE}\n${YAML.stringify(meta).trim()}\n\`\`\``,
    "## Acceptance criteria",
    ...card.acceptance.map((a) => `- ${a}`),
  ].join("\n");
  return { title: `${card.id} ${card.title}`, body, labels: labelsFor(card) };
}

export function labelsFor(
  card: Pick<Card, "status" | "type" | "risk" | "version" | "priorityCritical">,
): string[] {
  const labels = [
    `status:${card.status}`,
    `type:${card.type}`,
    `risk:${card.risk}`,
    `version:${card.version}`,
  ];
  if (card.priorityCritical) labels.push("priority:critical");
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
  const acceptance = (issue.body ?? "")
    .split("## Acceptance criteria")[1]
    ?.split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim());
  const id = String(meta.id ?? "");
  const parsed = Card.safeParse({
    ...meta,
    title: issue.title.startsWith(`${id} `) ? issue.title.slice(id.length + 1) : issue.title,
    status:
      issue.state === "closed"
        ? statusLabel === "cancelled"
          ? "cancelled"
          : "done"
        : (statusLabel ?? "ready"),
    acceptance: acceptance && acceptance.length > 0 ? acceptance : ["(see issue)"],
    issue: { number: issue.number, url: issue.html_url },
  });
  return parsed.success ? parsed.data : null;
}

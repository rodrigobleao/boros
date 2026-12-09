import { type Card, type CardStatus, cardMentions, issueCardId, type Project } from "@boros/shared";

/** What a fang or chew is told about its card, besides the project's own files. */
export function cardBrief(
  project: Project,
  card: Card,
  extras: {
    references: Array<{ github: string; sha: string; paths: string[]; dir: string }>;
    preyDir: string;
  },
): string {
  const others = project.repos.filter((r) => r.name !== card.repo);
  return [
    `## Card ${card.id}${card.alias ? ` (formerly ${card.alias})` : ""}: ${card.title}`,
    `- Repository: ${card.repo} · Type: ${card.type} · Risk: ${card.risk} · Version: ${card.version}`,
    `- Write scope: ${card.writeScope.join(", ")}`,
    `- Depends on: ${card.dependsOn.join(", ") || "nothing"} · Consumes: ${card.consumes.join(", ") || "nothing"} · Produces: ${card.produces.join(", ") || "nothing"}`,
    card.skills.length > 0 ? `- Project skills to use: ${card.skills.join(", ")}` : "",
    "",
    "### Acceptance criteria",
    ...card.acceptance.map((a) => `- ${a}`),
    others.length > 0
      ? `\n### Other repositories of this project (read-only)\n${others.map((r) => `- ${r.name} (${r.github}): ${r.path}`).join("\n")}`
      : "",
    extras.references.length > 0
      ? `\n### Reference implementations (read-only, pinned)\nPort the behaviour, not the code style: follow this repository's conventions.\n${extras.references.map((r) => `- ${r.github}@${r.sha.slice(0, 12)} at ${r.dir} — ${r.paths.join(", ")}`).join("\n")}`
      : "",
    `\n### boros prey (read-only)\n${extras.preyDir} — for cards that adopt or update a prey item.`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/** A bare issue reference in a card's text: an issue of the card's own repository (ADR 0035). */
const OWN_ISSUE = /(?<![\w/#-])#(\d+)(?![\w#])/g;

/**
 * The other cards a card depends on or mentions in its title, criteria or description, in that order: `repo#12`,
 * `#12` (in the card's own repository) and old `AREA-N` ids.
 */
export function relatedCardIds(card: Card): string[] {
  const text = [card.title, ...card.acceptance, card.description ?? ""].join("\n");
  const own = [...text.matchAll(OWN_ISSUE)].map((m) => issueCardId(card.repo, Number(m[1])));
  const ids = [...card.dependsOn, ...cardMentions(text), ...own];
  return [...new Set(ids)].filter((id) => id !== card.id && id !== card.alias);
}

export interface RelatedCard {
  id: string;
  title?: string;
  /** Undefined when boros has no such card. */
  status?: CardStatus;
  /** The short sha of the card's commit on the default branch, or null when it is not there. */
  mergedAs: string | null;
}

/**
 * The state of related cards as boros sees it now, for agents that cannot fetch: whether each one is merged comes
 * from the default branch after a fetch, never from the agent's own, possibly stale, refs.
 */
export function relatedCardsBrief(related: RelatedCard[], base: string): string {
  if (related.length === 0) return "";
  const line = (r: RelatedCard) =>
    `- ${r.id}${r.title ? ` ${r.title}` : ""}: ${r.status ?? "unknown to boros"}, ${
      r.mergedAs ? `merged into ${base} as ${r.mergedAs}` : `not on ${base}`
    }`;
  return [
    "### Related cards (from boros, fetched now)",
    `Cards merge by squash: a merged card is one new commit on ${base} that closes its issue (\`Closes #<number>\`), or for a card with an old id one whose subject holds \`(<ID>):\`. Its branch's own commits never reach ${base}, so commit ancestry never proves or disproves a merge. Your sandbox cannot fetch and local branches may lag: trust this list and \`${base}\`, which boros fetched for you.`,
    ...related.map(line),
  ].join("\n");
}

import type { Card, CardStatus, Project } from "@boros/shared";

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
    `## Card ${card.id}: ${card.title}`,
    `- Repository: ${card.repo} · Type: ${card.type} · Risk: ${card.risk} · Version: ${card.version}`,
    `- Write scope: ${card.writeScope.join(", ")}`,
    `- Depends on: ${card.dependsOn.join(", ") || "nothing"} · Consumes: ${card.consumes.join(", ") || "nothing"} · Produces: ${card.produces.join(", ") || "nothing"}`,
    card.skills.length > 0 ? `- Project skills to use: ${card.skills.join(", ")}` : "",
    claudeFilesNote(card.writeScope),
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

/** A path under a `.claude/` folder, at the root or deeper. */
const CLAUDE_DIR = /(^|\/)\.claude\//;
/** `.claude/` paths a fang never writes itself: protected folders go through write_request, settings never. */
const NOT_BY_SHELL =
  /(^|\/)\.claude\/(skills|agents|commands|hooks)(\/|$)|(^|\/)\.claude\/settings[^/]*\.json$/i;

/**
 * The scoped `.claude/` files a fang writes with a shell command (boros#1328): Claude Code refuses its Write and Edit
 * tools under `.claude/` in a dontAsk session even for a scoped file, while the shell sandbox lets the worktree be
 * written. Only the card's own scoped paths are named; empty when the scope names none.
 */
export function claudeFilesNote(writeScope: string[]): string {
  const paths = writeScope
    .map((p) => p.replace(/^\.\//, ""))
    .filter((p) => CLAUDE_DIR.test(p) && !NOT_BY_SHELL.test(p));
  if (paths.length === 0) return "";
  return `- .claude/ files in this write scope: ${paths.join(", ")}. Claude Code refuses its Write and Edit tools under .claude/ in this session: write these with a sandboxed shell command inside the worktree (Bash \`cat > <path> <<'EOF'\` with the whole new content, or \`git apply\` a patch), and never write any other .claude/ path.`;
}

const CARD_ID = /\b[A-Z][A-Z0-9]*-\d+\b/g;

/** The other cards a card depends on or mentions in its title, criteria or description, in that order. */
export function relatedCardIds(card: Card): string[] {
  const text = [card.title, ...card.acceptance, card.description ?? ""].join("\n");
  const ids = [...card.dependsOn, ...(text.match(CARD_ID) ?? [])];
  return [...new Set(ids)].filter((id) => id !== card.id);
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
    `Cards merge by squash: a merged card is one new commit on ${base} whose subject holds \`(<ID>):\`. Its branch's own commits never reach ${base}, so commit ancestry never proves or disproves a merge. Your sandbox cannot fetch and local branches may lag: trust this list and \`${base}\`, which boros fetched for you.`,
    ...related.map(line),
  ].join("\n");
}

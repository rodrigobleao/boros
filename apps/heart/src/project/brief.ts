import type { Card, Project } from "@boros/shared";

/** What a fang or chew is told about its card, besides the project's own files. */
export function cardBrief(
  project: Project,
  card: Card,
  extras: {
    references: Array<{ github: string; sha: string; paths: string[]; dir: string }>;
    catalogDir: string;
  },
): string {
  const others = project.repos.filter((r) => r.name !== card.repo);
  return [
    `## Card ${card.id}: ${card.title}`,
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
    `\n### BOROS catalog (read-only)\n${extras.catalogDir} — for cards that adopt or update a catalog item.`,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

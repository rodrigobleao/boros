import type { Card, Project } from "@boros/shared";
import type { CardsBackend } from "../../src/core/backend";

/** The title of the FIX card the contract suite files: one open card at a time, whatever the run. */
export const DISAGREEMENT_TITLE = "The GitHub fake and GitHub disagree in the contract suite";

const ENDED = new Set(["done", "cancelled"]);

/** The project that gets the card: boros itself, on its board (`boros: boros`). */
export function borosProject(repo: string): Project {
  return { slug: "boros", name: "boros", repos: [{ name: "boros", path: ".", github: repo }] };
}

function nextFixId(cards: Card[]): string {
  const taken = cards.map((c) => /^FIX-(\d+)$/.exec(c.id)?.[1]).map(Number);
  const max = Math.max(0, ...taken.filter((n) => Number.isInteger(n)));
  return `FIX-${max + 1}`;
}

function evidence(differences: string[], run: string): string {
  return [`### The GitHub contract suite disagreed (${run})`, "", ...differences.map((d) => `- ${d}`)].join(
    "\n",
  );
}

/**
 * Files one FIX card for the disagreement: while one is still open, the new run's differences are added to it as a
 * comment instead of a second card.
 */
export async function fileDisagreement(
  backend: CardsBackend,
  project: Project,
  differences: string[],
  run: string,
): Promise<{ filed: string } | { joined: string }> {
  const cards = await backend.listCards(project);
  const open = cards.find((c) => c.title === DISAGREEMENT_TITLE && !ENDED.has(c.status));
  if (open) {
    await backend.comment(project, open, evidence(differences, run));
    return { joined: open.id };
  }
  const repo = project.repos[0]?.name ?? project.slug;
  const card = await backend.createCard(project, {
    id: nextFixId(cards),
    title: DISAGREEMENT_TITLE,
    project: project.slug,
    repo,
    type: "fix",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["apps/heart/src/github/fake-issues.ts", "apps/heart/src/github/octokit-issues.ts"],
    tokenBudget: 100_000,
    acceptance: [
      `The fake and GitHub agree on every step of the contract suite: ${differences.join("; ").slice(0, 300)}`,
      "A unit test reproduces the difference against the fake.",
      "The project's checks pass.",
    ],
    references: [],
    createdAt: new Date().toISOString(),
  });
  await backend.comment(project, card, evidence(differences, run));
  return { filed: card.id };
}

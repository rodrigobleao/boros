import type { Card, CardStatus, Project } from "@boros/shared";
import type { CardsBackend } from "../../src/core/backend";

/**
 * The scenario the GitHub contract suite runs twice (HEART-154): on the GitHub port backed by the in-memory fake
 * (FakeIssues), and on the real GitHub against a sandbox repository and board. Each step is observed as card storage
 * gives it back; the fake is right only when both sides observe the same.
 */

/** What one step observed: the card's stored fields, or that the step failed. */
export interface Observation {
  step: string;
  seen: Record<string, unknown> | { error: true };
  /** Why the step failed: told with a disagreement, never compared (messages differ between the sides). */
  why?: string;
}

/** The fields a round trip must keep; issue numbers, URLs and times differ between the sides. */
const KEPT = [
  "id",
  "title",
  "status",
  "type",
  "risk",
  "version",
  "writeScope",
  "acceptance",
  "dependsOn",
  "skills",
] as const;

function view(card: Card | undefined): Record<string, unknown> {
  if (!card) return { missing: true };
  return Object.fromEntries(KEPT.map((k) => [k, card[k]]));
}

export function contractProject(repo: string): Project {
  return { slug: "contract", name: "boros contract", repos: [{ name: "sandbox", path: ".", github: repo }] };
}

export function contractCard(id: string): Card {
  return {
    id,
    title: `Contract check ${id}`,
    project: "contract",
    repo: "sandbox",
    type: "chore",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["contract/**"],
    tokenBudget: 1000,
    acceptance: ["the fake and GitHub agree"],
    references: [],
    createdAt: new Date().toISOString(),
  };
}

export interface ScenarioOptions {
  /** Listings to try before a card counts as missing: GitHub's search may lag a write. */
  settleTries?: number;
  wait?: (ms: number) => Promise<void>;
}

/** Create, list, move, rewrite, comment on and cancel one card; the observation of each step, in order. */
export async function runScenario(
  backend: CardsBackend,
  project: Project,
  card: Card,
  o: ScenarioOptions = {},
): Promise<Observation[]> {
  const observed: Observation[] = [];
  const tries = o.settleTries ?? 1;
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let current = card;
  const listed = async (expect: (c: Card) => boolean): Promise<Card | undefined> => {
    let found: Card | undefined;
    for (let i = 0; i < tries; i++) {
      found = (await backend.listCards(project)).find((c) => c.id === card.id);
      if (found && expect(found)) return found;
      if (i < tries - 1) await wait(2_000);
    }
    return found;
  };
  const run = async (step: string, act: () => Promise<Card | undefined>) => {
    try {
      const c = await act();
      if (c) current = c;
      observed.push({ step, seen: view(c) });
    } catch (e) {
      observed.push({ step, seen: { error: true }, why: e instanceof Error ? e.message : String(e) });
    }
  };
  const moved = (status: CardStatus) => async () => {
    await backend.setStatus(project, current, status);
    return listed((c) => c.status === status);
  };

  await run("create", () => backend.createCard(project, card));
  await run("list after create", () => listed(() => true));
  await run("move to in_progress", moved("in_progress"));
  const edited = `${card.title} (edited)`;
  await run("rewrite title and acceptance", async () => {
    await backend.updateCard(project, {
      ...current,
      title: edited,
      acceptance: [...current.acceptance, "edited"],
    });
    return listed((c) => c.title === edited);
  });
  await run("comment", async () => {
    await backend.comment(project, current, "boros contract check");
    return current;
  });
  await run("cancel", moved("cancelled"));
  return observed;
}

/** Where the two sides disagree, one line per step; empty when they agree. */
export function disagreements(fake: Observation[], github: Observation[]): string[] {
  const out: string[] = [];
  const steps = Math.max(fake.length, github.length);
  for (let i = 0; i < steps; i++) {
    const f = fake[i];
    const g = github[i];
    const a = JSON.stringify(f?.seen ?? null);
    const b = JSON.stringify(g?.seen ?? null);
    if (a === b) continue;
    const why = [f?.why && `fake: ${f.why}`, g?.why && `GitHub: ${g.why}`].filter(Boolean).join("; ");
    out.push(`${f?.step ?? g?.step}: the fake gave ${a}, GitHub gave ${b}${why ? ` (${why})` : ""}`);
  }
  return out;
}

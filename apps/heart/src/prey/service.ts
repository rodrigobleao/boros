import type { Project } from "@boros/shared";
import type { Db } from "../db/database";
import type { GitHub } from "../github/github";
import { detectStack, loadStackRules } from "../project/stack";
import { preyHistory } from "./history";
import { adoptedItems, loadPrey, type PreyItem, type PreyView, preyFor } from "./prey";

export interface ItemEvidence {
  /** Projects with at least one merged card while the item was adopted. */
  projects: number;
  /** Cards merged in repositories that had adopted the item. */
  cards: number;
  /** Of those, cards approved on the first review round with no escalation. */
  firstPass: number;
}

export type ReferenceStatus = "success" | "failure" | "pending" | "none" | "unknown";

/**
 * The prey as boros uses it: what fits a project, what each project adopted, and the evidence that an item
 * works — CI green at a recipe's commit, and how cards fared in the projects that adopted it.
 */
export class PreyService {
  constructor(
    private readonly d: {
      dir: string;
      db: Db;
      github?: () => Promise<GitHub>;
      now?: () => Date;
    },
  ) {}

  get dir(): string {
    return this.d.dir;
  }

  items(): { items: PreyItem[]; errors: string[] } {
    return loadPrey(this.d.dir);
  }

  stackOf(repoPaths: string[]): string[] {
    const rules = loadStackRules(this.d.dir);
    return [...new Set(repoPaths.flatMap((p) => detectStack(p, rules)))].sort();
  }

  view(project: Project): Array<PreyView & { evidence: ItemEvidence }> {
    const paths = project.repos.map((r) => r.path);
    const evidence = this.evidence();
    return preyFor(this.items().items, this.stackOf(paths), paths, preyHistory(this.d.dir)).map((v) => ({
      ...v,
      evidence: evidence.get(v.item.name) ?? { projects: 0, cards: 0, firstPass: 0 },
    }));
  }

  /** Record a merged card with the prey items its repository had adopted at that moment. */
  recordMerge(project: string, cardId: string, repoPath: string, firstPass: boolean): void {
    const items = [...adoptedItems(repoPath, preyHistory(this.d.dir)).entries()].map(
      ([name, version]) => `${name}@${version}`,
    );
    this.d.db.run(
      `INSERT OR REPLACE INTO prey_usage (project, card_id, items, first_pass, merged_at) VALUES (?, ?, ?, ?, ?)`,
      project,
      cardId,
      JSON.stringify(items),
      firstPass ? 1 : 0,
      (this.d.now ?? (() => new Date()))().toISOString(),
    );
  }

  evidence(): Map<string, ItemEvidence> {
    const rows = this.d.db.all<{ project: string; items: string; first_pass: number }>(
      "SELECT project, items, first_pass FROM prey_usage",
    );
    const acc = new Map<string, { projects: Set<string>; cards: number; firstPass: number }>();
    for (const row of rows) {
      for (const tag of JSON.parse(row.items) as string[]) {
        const name = tag.split("@")[0] ?? tag;
        const e = acc.get(name) ?? { projects: new Set<string>(), cards: 0, firstPass: 0 };
        e.projects.add(row.project);
        e.cards++;
        e.firstPass += row.first_pass;
        acc.set(name, e);
      }
    }
    return new Map(
      [...acc].map(([k, v]) => [k, { projects: v.projects.size, cards: v.cards, firstPass: v.firstPass }]),
    );
  }

  /** CI state of a reference commit in its own repository. Final states are cached. */
  async referenceStatus(github: string, sha: string): Promise<ReferenceStatus> {
    const key = `ci:${github}@${sha}`;
    const cached = this.d.db.kvGet(key) as ReferenceStatus | null;
    if (cached) return cached;
    if (!this.d.github) return "unknown";
    try {
      const state = await (await this.d.github()).checks(github, sha);
      // Cancelled CI says nothing about the code, and may run again: not cached.
      if (state === "cancelled") return "unknown";
      if (state !== "pending") this.d.db.kvSet(key, state);
      return state;
    } catch {
      return "unknown";
    }
  }

  /** Everything the Prey screen shows. */
  async overview(projects: Project[]) {
    const { items, errors } = this.items();
    const evidence = this.evidence();
    const history = preyHistory(this.d.dir);
    const adoption = projects.map((p) => {
      const adopted = new Map<string, string>();
      for (const r of p.repos) for (const [k, v] of adoptedItems(r.path, history)) adopted.set(k, v);
      return { project: p.slug, adopted };
    });
    const out = [];
    for (const item of items) {
      out.push({
        name: item.name,
        kind: item.kind,
        version: item.version,
        description: item.description,
        applies: item.applies,
        reference: item.reference ?? null,
        referenceStatus: item.reference
          ? await this.referenceStatus(item.reference.github, item.reference.sha)
          : null,
        evidence: evidence.get(item.name) ?? { projects: 0, cards: 0, firstPass: 0 },
        adoptedBy: adoption
          .filter((a) => a.adopted.has(item.name))
          .map((a) => ({ project: a.project, version: a.adopted.get(item.name) as string })),
      });
    }
    return { dir: this.d.dir, items: out, errors };
  }
}

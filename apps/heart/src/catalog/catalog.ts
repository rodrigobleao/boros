import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { Reference } from "@boros/shared";
import YAML from "yaml";
import { z } from "zod";

/**
 * The BOROS catalog: skills, guidelines, processes and recipes recommended for projects. Projects never depend on
 * BOROS: an adopted item is copied into the project's own standard files (`.claude/skills`, `.claude/rules`, …)
 * through a normal PR, and carries `metadata.boros-catalog: <name>@<version>` in its frontmatter so BOROS can
 * later offer updates (evolve).
 *
 * Layout: `catalog/<kind folder>/<name>/item.yaml` + `files/` (the payload, laid out as it lands in a repository).
 * Recipes and third-party skills have no payload: they point to a reference implementation pinned by commit.
 */
export const CATALOG_KINDS = ["skill", "guideline", "process", "recipe"] as const;
const FOLDER: Record<(typeof CATALOG_KINDS)[number], string> = {
  skill: "skills",
  guideline: "guidelines",
  process: "processes",
  recipe: "recipes",
};

export const CatalogItem = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  kind: z.enum(CATALOG_KINDS),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  description: z.string().min(1),
  /** Stack tags this item fits ("all" = every project). */
  applies: z.array(z.string()).min(1),
  /** The question the interview asks before offering it. */
  question: z.string().min(1),
  /** Notes for the agent that installs it (adapt to the project, files to merge, …). */
  install: z.string().optional(),
  /** Recipes and third-party skills: the implementation to port, pinned by commit. */
  reference: Reference.optional(),
});
export type CatalogItem = z.infer<typeof CatalogItem> & { dir: string; files: string[] };

function walk(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const p = join(dir, entry);
    return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p)];
  });
}

export function loadCatalog(root: string): { items: CatalogItem[]; errors: string[] } {
  const items: CatalogItem[] = [];
  const errors: string[] = [];
  for (const kind of CATALOG_KINDS) {
    const kindDir = join(root, FOLDER[kind]);
    if (!existsSync(kindDir)) continue;
    for (const name of readdirSync(kindDir)) {
      const dir = join(kindDir, name);
      const file = join(dir, "item.yaml");
      if (!existsSync(file)) continue;
      const parsed = CatalogItem.safeParse(YAML.parse(readFileSync(file, "utf8")));
      if (!parsed.success) {
        errors.push(`${relative(root, file)}: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        continue;
      }
      if (parsed.data.kind !== kind || parsed.data.name !== name) {
        errors.push(`${relative(root, file)}: kind and name must match its folder`);
        continue;
      }
      items.push({ ...parsed.data, dir, files: walk(join(dir, "files")) });
    }
  }
  return { items: items.sort((a, b) => a.name.localeCompare(b.name)), errors };
}

export function matches(item: CatalogItem, stack: string[]): boolean {
  return item.applies.includes("all") || item.applies.some((t) => stack.includes(t));
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Items adopted in a repository: read from the frontmatter of its rules and skills. */
export function adoptedItems(repoPath: string): Map<string, string> {
  const found = new Map<string, string>();
  const candidates = [
    ...walk(join(repoPath, ".claude/rules")).map((f) => join(repoPath, ".claude/rules", f)),
    ...walk(join(repoPath, ".claude/skills"))
      .filter((f) => f.endsWith("SKILL.md"))
      .map((f) => join(repoPath, ".claude/skills", f)),
  ].filter((f) => f.endsWith(".md"));
  for (const file of candidates) {
    const fm = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))?.[1];
    if (!fm) continue;
    try {
      const meta = (YAML.parse(fm) as { metadata?: Record<string, unknown> })?.metadata;
      const tag = meta?.["boros-catalog"];
      if (typeof tag === "string" && tag.includes("@")) {
        const [name, version] = tag.split("@") as [string, string];
        const current = found.get(name);
        if (!current || compareVersions(version, current) > 0) found.set(name, version);
      }
    } catch {
      // not our frontmatter
    }
  }
  return found;
}

export interface CatalogView {
  item: CatalogItem;
  adopted: string | null;
  updateAvailable: boolean;
}

/** What the interview and evolve see for a set of repositories with a given stack. */
export function catalogFor(items: CatalogItem[], stack: string[], repoPaths: string[]): CatalogView[] {
  const adopted = new Map<string, string>();
  for (const p of repoPaths) for (const [k, v] of adoptedItems(p)) adopted.set(k, v);
  return items
    .filter((item) => matches(item, stack) || adopted.has(item.name))
    .map((item) => {
      const version = adopted.get(item.name) ?? null;
      return {
        item,
        adopted: version,
        updateAvailable: version !== null && compareVersions(item.version, version) > 0,
      };
    });
}

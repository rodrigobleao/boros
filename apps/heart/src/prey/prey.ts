import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { Reference } from "@boros/shared";
import YAML from "yaml";
import { z } from "zod";
import type { PreyHistory } from "./history";

/**
 * The boros prey: skills, guidelines, processes and recipes recommended for projects. Projects never depend on
 * boros: an adopted item is copied into the project's own standard files (`.claude/skills`, `.claude/rules`, …)
 * through a normal PR, unchanged. boros recognises it by its content against the prey's history (history.ts), so it
 * can later offer updates (evolve).
 *
 * Layout: `prey/<kind folder>/<name>/item.yaml` + `files/` (the payload, laid out as it lands in a repository).
 * Recipes and third-party skills have no payload: they point to a reference implementation pinned by commit.
 */
export const PREY_KINDS = ["skill", "guideline", "process", "recipe"] as const;
const FOLDER: Record<(typeof PREY_KINDS)[number], string> = {
  skill: "skills",
  guideline: "guidelines",
  process: "processes",
  recipe: "recipes",
};

export const PreyItem = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  kind: z.enum(PREY_KINDS),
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
export type PreyItem = z.infer<typeof PreyItem> & { dir: string; files: string[] };

function walk(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const p = join(dir, entry);
    return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p)];
  });
}

export function loadPrey(root: string): { items: PreyItem[]; errors: string[] } {
  const items: PreyItem[] = [];
  const errors: string[] = [];
  for (const kind of PREY_KINDS) {
    const kindDir = join(root, FOLDER[kind]);
    if (!existsSync(kindDir)) continue;
    for (const name of readdirSync(kindDir)) {
      const dir = join(kindDir, name);
      const file = join(dir, "item.yaml");
      if (!existsSync(file)) continue;
      const parsed = PreyItem.safeParse(YAML.parse(readFileSync(file, "utf8")));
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

export function matches(item: PreyItem, stack: string[]): boolean {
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

/** Where an item may be: at a path the prey ships, or moved elsewhere among the rules and skills. */
function candidates(repoPath: string, history: PreyHistory): string[] {
  const rules = walk(join(repoPath, ".claude/rules")).map((f) => join(".claude/rules", f));
  const skills = walk(join(repoPath, ".claude/skills"))
    .filter((f) => f.endsWith("SKILL.md"))
    .map((f) => join(".claude/skills", f));
  return [...new Set([...history.paths, ...rules, ...skills])]
    .map((f) => join(repoPath, f))
    .filter((f) => existsSync(f) && statSync(f).isFile());
}

/**
 * Items adopted in a repository: those with a file identical to one the prey shipped. A file the project edited
 * matches no version. The version of an item is the one most of its files match (a file may be the same in
 * several versions), and the newest of those on a tie.
 */
export function adoptedItems(repoPath: string, history: PreyHistory): Map<string, string> {
  const matched = new Map<string, Map<string, number>>();
  for (const file of candidates(repoPath, history)) {
    // Once per file, even if the same content was shipped at several paths.
    const tags = new Set(history.of(readFileSync(file)).map((s) => `${s.name}@${s.version}`));
    for (const tag of tags) {
      const [name, version] = tag.split("@") as [string, string];
      const versions = matched.get(name) ?? new Map<string, number>();
      versions.set(version, (versions.get(version) ?? 0) + 1);
      matched.set(name, versions);
    }
  }
  return new Map(
    [...matched].map(([name, versions]) => {
      const [best] = [...versions].sort(([a, n], [b, m]) => m - n || compareVersions(b, a));
      return [name, (best as [string, number])[0]];
    }),
  );
}

export interface PreyView {
  item: PreyItem;
  adopted: string | null;
  updateAvailable: boolean;
}

/** What the interview and evolve see for a set of repositories with a given stack. */
export function preyFor(
  items: PreyItem[],
  stack: string[],
  repoPaths: string[],
  history: PreyHistory,
): PreyView[] {
  const adopted = new Map<string, string>();
  for (const p of repoPaths) for (const [k, v] of adoptedItems(p, history)) adopted.set(k, v);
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

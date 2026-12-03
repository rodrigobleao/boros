import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { z } from "zod";

/**
 * Stack detection rules come from the catalog (`stacks.yaml`): the catalog owns the taxonomy its items use, so a new
 * stack never needs a change in BOROS.
 */
export const StackRule = z.object({
  tag: z.string(),
  files: z.array(z.string()).optional(),
  npm: z.array(z.string()).optional(),
  contains: z.array(z.object({ file: z.string(), text: z.string() })).optional(),
});
export type StackRule = z.infer<typeof StackRule>;

export function loadStackRules(catalogDir: string): StackRule[] {
  const file = join(catalogDir, "stacks.yaml");
  if (!existsSync(file)) return [];
  const parsed = z.object({ stacks: z.array(StackRule) }).safeParse(YAML.parse(readFileSync(file, "utf8")));
  return parsed.success ? parsed.data.stacks : [];
}

function npmDependencies(repoPath: string): Set<string> {
  const file = join(repoPath, "package.json");
  if (!existsSync(file)) return new Set();
  try {
    const pkg = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, string> | undefined>;
    return new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies }));
  } catch {
    return new Set();
  }
}

/** Detect the stack tags of one repository with the catalog's rules. */
export function detectStack(repoPath: string, rules: StackRule[]): string[] {
  const deps = npmDependencies(repoPath);
  const read = (f: string) => {
    const p = join(repoPath, f);
    return existsSync(p) ? readFileSync(p, "utf8").toLowerCase() : "";
  };
  const tags = rules
    .filter(
      (r) =>
        (r.files ?? []).some((f) => existsSync(join(repoPath, f))) ||
        (r.npm ?? []).some((d) => deps.has(d)) ||
        (r.contains ?? []).some((c) => read(c.file).includes(c.text.toLowerCase())),
    )
    .map((r) => r.tag);
  return [...new Set(tags)].sort();
}

/** The commit the repository's checked-out branch points to, read from .git without running git. */
export function headSha(repoPath: string): string | null {
  const gitDir = join(repoPath, ".git");
  try {
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head || null;
    const ref = head.slice(5);
    const loose = join(gitDir, ref);
    if (existsSync(loose)) return readFileSync(loose, "utf8").trim();
    const packed = readFileSync(join(gitDir, "packed-refs"), "utf8")
      .split("\n")
      .find((l) => l.endsWith(` ${ref}`));
    return packed?.split(" ")[0] ?? null;
  } catch {
    return null;
  }
}

/** What BOROS tells a head about a repository, without requiring anything from it. */
export function describeRepo(
  repoPath: string,
  rules: StackRule[],
): { stack: string[]; files: string[]; head: string | null } {
  const files = ["AGENTS.md", "CLAUDE.md", ".claude/rules", ".claude/skills", "docs/adr"].filter((f) =>
    existsSync(join(repoPath, f)),
  );
  return { stack: detectStack(repoPath, rules), files, head: headSha(repoPath) };
}

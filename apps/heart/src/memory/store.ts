import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryFrontmatter, MemoryItem, MemoryName } from "@boros/shared";
import { parse, stringify } from "yaml";

/** A memory file that could not be read; it is skipped and reported. */
export interface MemoryProblem {
  file: string;
  reason: string;
}

export type MemoryScope = "global" | { project: string };

const INDEX = "MEMORY.md";

/**
 * The head's memory, stored as markdown files in the settings repository: `memory/global/<name>.md` and
 * `memory/projects/<slug>/<name>.md`, each folder with a `MEMORY.md` index. Every write calls `onWrite`
 * (the settings auto-commit schedule). A broken file is skipped and reported, never thrown.
 */
export class MemoryStore {
  constructor(
    private readonly settingsRepo: string,
    private readonly onWrite: () => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  private dir(scope: MemoryScope): string {
    if (scope === "global") return join(this.settingsRepo, "memory", "global");
    if (!/^[A-Za-z0-9._-]+$/.test(scope.project) || scope.project.startsWith(".")) {
      throw new Error(`invalid project slug: ${scope.project}`);
    }
    return join(this.settingsRepo, "memory", "projects", scope.project);
  }

  private scopeLabel(scope: MemoryScope): string {
    return scope === "global" ? "global" : `project:${scope.project}`;
  }

  /** Creates or updates an item (keeping `created` on update) and rewrites the folder's index. */
  write(
    scope: MemoryScope,
    input: {
      name: string;
      description: string;
      type: MemoryFrontmatter["type"];
      body: string;
      source?: string;
    },
  ): MemoryItem {
    const name = MemoryName.parse(input.name);
    const dir = this.dir(scope);
    mkdirSync(dir, { recursive: true });
    const stamp = this.now().toISOString();
    const previous = this.readOne(dir, `${name}.md`);
    const front = MemoryFrontmatter.parse({
      name,
      description: input.description.replace(/\s+/g, " ").trim(),
      scope: this.scopeLabel(scope),
      type: input.type,
      created: "item" in previous ? previous.item.created : stamp,
      updated: stamp,
      ...(input.source ? { source: input.source } : {}),
    });
    const item: MemoryItem = { ...front, body: input.body.trim() };
    const text = `---\n${stringify(front).trimEnd()}\n---\n\n${item.body}\n`;
    const file = join(dir, `${name}.md`);
    writeFileSync(`${file}.tmp`, text);
    renameSync(`${file}.tmp`, file);
    this.rewriteIndex(dir);
    this.onWrite();
    return item;
  }

  /** Removes an item; false when it did not exist. */
  remove(scope: MemoryScope, name: string): boolean {
    const dir = this.dir(scope);
    const file = join(dir, `${MemoryName.parse(name)}.md`);
    try {
      rmSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw e;
    }
    this.rewriteIndex(dir);
    this.onWrite();
    return true;
  }

  /** The valid items of a scope, by name, and the files that were skipped. */
  list(scope: MemoryScope): { items: MemoryItem[]; problems: MemoryProblem[] } {
    return this.readDir(this.dir(scope));
  }

  /** The project slugs that have a memory folder. */
  projects(): string[] {
    try {
      return readdirSync(join(this.settingsRepo, "memory", "projects"), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  private readDir(dir: string): { items: MemoryItem[]; problems: MemoryProblem[] } {
    const items: MemoryItem[] = [];
    const problems: MemoryProblem[] = [];
    let files: string[];
    try {
      files = readdirSync(dir)
        .filter((f) => f.endsWith(".md") && f !== INDEX)
        .sort();
    } catch {
      return { items, problems };
    }
    for (const f of files) {
      const r = this.readOne(dir, f);
      if ("item" in r) items.push(r.item);
      else problems.push({ file: join(dir, f), reason: r.problem });
    }
    return { items, problems };
  }

  private readOne(dir: string, file: string): { item: MemoryItem } | { problem: string } {
    let text: string;
    try {
      text = readFileSync(join(dir, file), "utf8");
    } catch (e) {
      return { problem: `unreadable: ${(e as Error).message}` };
    }
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    if (!m) return { problem: "missing frontmatter" };
    let raw: unknown;
    try {
      raw = parse(m[1] ?? "");
    } catch (e) {
      return { problem: `invalid frontmatter: ${(e as Error).message}` };
    }
    const parsed = MemoryItem.safeParse({ ...(raw as object), body: (m[2] ?? "").trim() });
    if (!parsed.success)
      return { problem: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
    if (`${parsed.data.name}.md` !== file)
      return { problem: `name ${parsed.data.name} does not match the file name` };
    return { item: parsed.data };
  }

  private rewriteIndex(dir: string): void {
    const { items } = this.readDir(dir);
    const lines = items.map((i) => `- [${i.name}](${i.name}.md) — ${i.description}`);
    writeFileSync(join(dir, INDEX), lines.length ? `${lines.join("\n")}\n` : "");
  }
}

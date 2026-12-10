import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Git } from "../git";

/**
 * Migrations numbered at merge (FIX-108, ADR 0057). A card adds a migration as `<dir>/migrations/NNNN-what.<ext>`
 * with the next number free on its own base and lists it in the registry `<dir>/migrations.<ext>`. Cards that add
 * migrations run at once, so two of them may take the same number: when a card merges, its new migrations are
 * renumbered to follow the highest number on the default branch, in merge order, and the registry merges keeping both
 * sides' lines (a union merge, see registryMergeDriver).
 */

/** A numbered migration file: `<dir>/migrations/NNNN-what.<ext>`, the number four digits or more. */
export interface NumberedMigration {
  path: string;
  /** The folder that holds it (`<dir>/migrations`). */
  folder: string;
  number: number;
  /** The digits of the number as written (their count is kept when renumbering). */
  digits: string;
  /** What follows the number and its dash: `what.ts`. */
  rest: string;
}

const NUMBERED = /^((?:.*\/)?migrations)\/(\d{4,})-([^/]+)$/;

/** The numbered migration a path names, or null when it names none. */
export function numberedMigration(path: string): NumberedMigration | null {
  const m = NUMBERED.exec(path);
  if (!m) return null;
  const [, folder = "", digits = "", rest = ""] = m;
  return { path, folder, number: Number(digits), digits, rest };
}

/** The stem of a migration file: its name without the extension (`0020-what`), as imports name it. */
export function stem(m: { digits: string; rest: string }): string {
  return `${m.digits}-${m.rest.replace(/\.[^.]+$/, "")}`;
}

/** The registry that lists the migrations of `folder`: the sibling file `migrations.<ext>` of the same extension. */
export function registryPath(folder: string, rest: string): string {
  const ext = /\.[^.]+$/.exec(rest)?.[0] ?? "";
  return `${folder}${ext}`;
}

/**
 * Whether a tracked file is a migration registry: a `migrations.<ext>` file next to a `migrations/` folder that holds
 * numbered migrations. A registry only lists migrations: two cards that each add one merge it without conflict.
 */
export function isRegistry(path: string, tracked: readonly string[]): boolean {
  const m = /^((?:.*\/)?migrations)\.[^./]+$/.exec(path);
  if (!m) return false;
  const folder = m[1] as string;
  return tracked.some((f) => numberedMigration(f)?.folder === folder);
}

/** A renumbered migration. */
export interface Renumbering {
  from: string;
  to: string;
}

/** The numbered migrations of `ref`, by folder. */
async function migrationsAt(git: Git, ref: string): Promise<NumberedMigration[]> {
  const out = await git.run("ls-tree", "-r", "--name-only", ref);
  return out
    .split("\n")
    .map(numberedMigration)
    .filter((m): m is NumberedMigration => m !== null);
}

/**
 * The numbered migrations a branch adds since it left `base`. A file `base` already holds with the same content is not
 * added: the branch was built on a commit that has since been squash-merged, so the merge base predates it.
 */
export async function addedMigrations(git: Git, base: string): Promise<NumberedMigration[]> {
  const out = await git.run("diff", "--name-only", "--diff-filter=A", `${base}...HEAD`);
  const differs = new Set((await git.run("diff", "--name-only", "--no-renames", base, "HEAD")).split("\n"));
  return out
    .split("\n")
    .filter((path) => differs.has(path))
    .map(numberedMigration)
    .filter((m): m is NumberedMigration => m !== null);
}

/**
 * Numbers taken by more than one migration file in the same folder at `ref` (`folder/NNNN`), among `folders` (every
 * folder when absent); empty when none.
 */
export async function duplicateMigrations(
  git: Git,
  ref = "HEAD",
  folders?: ReadonlySet<string>,
): Promise<string[]> {
  const seen = new Map<string, number>();
  for (const m of await migrationsAt(git, ref)) {
    if (folders && !folders.has(m.folder)) continue;
    const key = `${m.folder}/${m.digits}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([k]) => k);
}

/**
 * What the branch's new migrations must be renamed to so they follow the highest number of their folder on `base`,
 * consecutively, in the order the branch numbered them. Empty when they already do.
 */
export async function plannedRenumbering(git: Git, base: string): Promise<Renumbering[]> {
  const added = await addedMigrations(git, base);
  if (added.length === 0) return [];
  const onBase = await migrationsAt(git, base);
  const out: Renumbering[] = [];
  for (const folder of new Set(added.map((m) => m.folder))) {
    const mine = added
      .filter((m) => m.folder === folder)
      .sort((a, b) => a.number - b.number || a.rest.localeCompare(b.rest));
    const top = Math.max(0, ...onBase.filter((m) => m.folder === folder).map((m) => m.number));
    mine.forEach((m, i) => {
      const digits = String(top + 1 + i).padStart(m.digits.length, "0");
      if (digits !== m.digits) out.push({ from: m.path, to: `${folder}/${digits}-${m.rest}` });
    });
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite a text for the renumberings: each old stem becomes the new one, and in a migration file its `version: N`.
 * In a registry, an import binding named after the old number (`m20` for `0020-what`) is renamed too. Placeholders
 * first, so a chain (20 → 21 while 21 → 22) never renames twice.
 */
export function renumberText(
  text: string,
  renames: Renumbering[],
  kind: "registry" | "migration" | "other",
): string {
  const pairs = renames.flatMap((r) => {
    const a = numberedMigration(r.from);
    const b = numberedMigration(r.to);
    return a && b ? [{ a, b }] : [];
  });
  let out = text;
  const swaps: Array<[string, string]> = [];
  pairs.forEach(({ a, b }, i) => {
    const token = `\u0000${i}\u0000`;
    if (kind === "registry") {
      const binding = new RegExp(
        `import\\s*\\{[^}]*\\bas\\s+([A-Za-z_$][\\w$]*?)${a.number}\\s*\\}\\s*from\\s*["'][^"']*/${escapeRegExp(stem(a))}(?:\\.[^"']+)?["']`,
      ).exec(out);
      if (binding) {
        const prefix = binding[1] as string;
        const id = `\u0001${i}\u0001`;
        out = out.replace(new RegExp(`(?<![\\w$])${escapeRegExp(prefix)}${a.number}(?![\\w$])`, "g"), id);
        swaps.push([id, `${prefix}${b.number}`]);
      }
    }
    if (kind === "migration")
      out = out.replace(new RegExp(`(\\bversion\\s*:\\s*)${a.number}(?!\\d)`, "g"), `$1\u0002${i}\u0002`);
    swaps.push([`\u0002${i}\u0002`, String(b.number)]);
    out = out.split(stem(a)).join(token);
    swaps.push([token, stem(b)]);
  });
  for (const [from, to] of swaps) out = out.split(from).join(to);
  return out;
}

/**
 * Number the branch's new migrations after `base`'s highest (see plannedRenumbering). The branch is squashed into one
 * commit (`message`) holding the renamed files, their versions and every reference the branch's files make to them,
 * so a rebase replays the registry's additions once. Returns what was renamed; nothing is touched when nothing must
 * be. Call it with `base` fetched and the worktree clean.
 */
export async function numberMigrations(
  git: Git,
  worktree: string,
  base: string,
  message: string,
): Promise<Renumbering[]> {
  const renames = await plannedRenumbering(git, base);
  if (renames.length === 0) return [];
  const changed = (await git.run("diff", "--name-only", "--diff-filter=d", `${base}...HEAD`))
    .split("\n")
    .filter((f) => f !== "");
  const fork = await git.run("merge-base", "HEAD", base);
  await git.run("reset", "--soft", fork);
  for (const r of renames) await git.run("mv", r.from, r.to);
  const moved = new Map(renames.map((r) => [r.from, r.to]));
  const registries = new Set(
    renames.flatMap((r) => {
      const m = numberedMigration(r.from);
      return m ? [registryPath(m.folder, m.rest)] : [];
    }),
  );
  for (const file of new Set(changed.map((f) => moved.get(f) ?? f))) {
    const abs = join(worktree, file);
    if (!existsSync(abs)) continue;
    const kind = registries.has(file) ? "registry" : numberedMigration(file) ? "migration" : "other";
    const before = readFileSync(abs, "utf8");
    // Only the renamed migrations carry the version that changes; other new files keep theirs.
    const own = kind === "migration" && !renames.some((r) => r.to === file) ? "other" : kind;
    const after = renumberText(before, renames, own);
    if (after !== before) writeFileSync(abs, after);
  }
  await git.run("add", "-A");
  await git.run("commit", "--allow-empty", "-m", message);
  return renames;
}

const REGISTRY_DRIVER = "boros-registry";

/**
 * A union merge that never repeats a line both sides hold. Git joins two conflicts at most three lines apart into one,
 * and its union driver then writes the lines between them once per side: in a compact registry the imports and the
 * array entries are that close. So every line is followed by four filler lines made from it, which keeps separate
 * changes apart while `git merge-file` runs; the fillers are dropped from the result. It must hold no `%` other than
 * git's own placeholders (%O base, %A ours and the result, %B theirs).
 */
const registryMergeDriver = [
  String.raw`for f in %O %A %B; do awk '{ print; for (i = 1; i <= 4; i++) print "\001boros " i " " $0 }' "$f" > "$f.pad" && mv "$f.pad" "$f" || exit 2; done`,
  "git merge-file -q --union %A %O %B",
  String.raw`awk '!/^\001boros /' %A > %A.out && mv %A.out %A`,
].join(" && ");

/**
 * Make `registry` merge with registryMergeDriver, in the repository's local config and `info/attributes`. The union
 * line goes first because the last matching line wins: the caller's `Git.unionMerge` then finds it and adds nothing.
 */
async function useRegistryDriver(git: Git, registry: string): Promise<void> {
  const key = `merge.${REGISTRY_DRIVER}.driver`;
  if ((await git.tryRun("config", "--local", "--get", key)).out !== registryMergeDriver)
    await git.run("config", "--local", key, registryMergeDriver);
  const common = await git.run("rev-parse", "--path-format=absolute", "--git-common-dir");
  const attributes = join(common, "info", "attributes");
  const current = existsSync(attributes) ? readFileSync(attributes, "utf8") : "";
  const own = `${registry} merge=${REGISTRY_DRIVER}`;
  if (current.split("\n").includes(own)) return;
  mkdirSync(dirname(attributes), { recursive: true });
  const gap = current && !current.endsWith("\n") ? "\n" : "";
  writeFileSync(attributes, `${current}${gap}${registry} merge=union\n${own}\n`);
}

/**
 * The registries the branch's new migrations are listed in, existing in the worktree, each set to merge keeping both
 * sides' lines.
 */
export async function touchedRegistries(git: Git, worktree: string, base: string): Promise<string[]> {
  const out = new Set<string>();
  for (const m of await addedMigrations(git, base)) {
    const r = registryPath(m.folder, m.rest);
    if (existsSync(join(worktree, r))) out.add(r);
  }
  for (const registry of out) await useRegistryDriver(git, registry);
  return [...out];
}

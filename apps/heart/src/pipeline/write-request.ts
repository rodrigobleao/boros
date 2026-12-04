import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Card, WriteRequest, WriteRequestFile } from "@boros/shared";
import { execa } from "execa";
import picomatch from "picomatch";
import { type CatalogItem, loadCatalog } from "../catalog/catalog";
import { shippedAt } from "../catalog/history";
import { Git } from "../git";
import { parseScope } from "../scheduler/scope";
import { WriteAsk } from "../sessions/protocol";

/**
 * Protected paths: agents cannot write them, so the heart does, after the user approved. The heart runs outside
 * any sandbox, which makes every check here a safety rule.
 */
const PROTECTED = [".claude/skills/", ".claude/agents/", ".claude/commands/", ".claude/hooks/"];
/** Longest diff kept in a request; the user sees the files' paths in full either way. */
const MAX_DIFF = 50_000;
const SETTINGS = /(^|\/)\.claude\/settings[^/]*\.json$/i;

export interface PreparedWrite {
  request: WriteRequest;
  /** Catalog files that are executable in the catalog (hooks, scripts). */
  executable: string[];
}

export type Preparation =
  /** Not allowed: the user is never asked. */
  | { outcome: "rejected"; reason: string }
  /** A catalog copy would overwrite the project's own changes: the user decides what to do. */
  | { outcome: "conflict"; item: string; paths: string[]; diff: string }
  | ({ outcome: "ready" } & PreparedWrite);

/** Whether a path of the card's repository is inside its write scope. */
export function scopeMatcher(card: Pick<Card, "repo" | "writeScope">): (path: string) => boolean {
  const matchers = card.writeScope
    .map((w) => parseScope(w, card.repo))
    .filter((x) => x.repo === card.repo)
    .map((x) => picomatch(x.glob, { dot: true }));
  return (path) => matchers.some((m) => m(path));
}

function pathProblem(
  path: string,
  inScope: (path: string) => boolean,
  protectedOnly: boolean,
): string | null {
  const segments = path.split("/");
  if (
    /[\\\p{Cc}]/u.test(path) ||
    segments.some((s) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git")
  )
    return "is not a plain relative path";
  if (SETTINGS.test(path)) return "is a settings file, which is never written for an agent";
  if (protectedOnly && !PROTECTED.some((p) => path.startsWith(p)))
    return `is not under a protected path (${PROTECTED.map((p) => `${p}**`).join(", ")})`;
  if (!inScope(path)) return "is outside the card's write scope";
  return null;
}

type Inspection = { current: string | null; mode: number | null } | { problem: string };

/** Read a target in the worktree without ever following a link out of it. */
function inspect(worktree: string, path: string): Inspection {
  const segments = path.split("/");
  let at = worktree;
  for (const [i, segment] of segments.entries()) {
    at = join(at, segment);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) return { problem: "goes through a symbolic link" };
    if (i < segments.length - 1) {
      if (!stat.isDirectory()) return { problem: "has a parent that is not a directory" };
      continue;
    }
    if (!stat.isFile()) return { problem: "is not a regular file" };
    const current = text(readFileSync(at));
    if (current === null) return { problem: "exists and is not a UTF-8 text file" };
    return { current, mode: stat.mode & 0o777 };
  }
  return { current: null, mode: null };
}

function text(bytes: Buffer): string | null {
  const s = bytes.toString("utf8");
  return Buffer.from(s, "utf8").equals(bytes) ? s : null;
}

function adoptedTag(content: string): { name: string; version: string } | null {
  const m = /^---\n[\s\S]*?boros-catalog:\s*["']?([a-z0-9-]+)@(\d+\.\d+\.\d+)[\s\S]*?\n---/.exec(content);
  return m ? { name: m[1] as string, version: m[2] as string } : null;
}

async function unifiedDiff(files: WriteRequestFile[]): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "boros-diff-"));
  try {
    const out: string[] = [];
    for (const f of files) {
      for (const [side, content] of [
        ["current", f.current ?? ""],
        ["proposed", f.proposed],
      ] as const) {
        mkdirSync(dirname(join(dir, side, f.path)), { recursive: true });
        writeFileSync(join(dir, side, f.path), content);
      }
      const r = await execa(
        "git",
        ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-prefix", "--"].concat(
          `current/${f.path}`,
          `proposed/${f.path}`,
        ),
        { cwd: dir, reject: false },
      );
      // 0: equal, 1: different; anything else is a failure.
      if (r.exitCode !== 0 && r.exitCode !== 1) throw new Error(`git diff failed: ${r.stderr}`);
      out.push(r.stdout);
    }
    return out.join("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface Source {
  path: string;
  content: string;
  executable: boolean;
}

function catalogSources(
  catalogDir: string,
  tag: string,
): { item: CatalogItem; sources: Source[] } | { reason: string } {
  const [name, version] = tag.split("@") as [string, string];
  const item = loadCatalog(catalogDir).items.find((i) => i.name === name);
  if (!item) return { reason: `the catalog has no item "${name}"` };
  if (item.version !== version)
    return { reason: `the current version of "${name}" in the catalog is ${item.version}, not ${version}` };
  if (item.files.length === 0) return { reason: `"${name}" has no files to copy` };
  const sources: Source[] = [];
  for (const file of item.files) {
    const source = join(item.dir, "files", file);
    const content = text(readFileSync(source));
    if (content === null) return { reason: `${file} of "${name}" is not a UTF-8 text file` };
    sources.push({ path: file, content, executable: (lstatSync(source).mode & 0o111) !== 0 });
  }
  return { item, sources };
}

/** Validate what a fang asked for and build the request the user will see. Writes nothing. */
export async function prepareWrite(args: {
  ask: unknown;
  project: string;
  card: Card;
  worktree: string;
  catalogDir: string;
  /** A fang's request may only target protected paths; the heart's own adoptions (ADR 0016) any plain path. */
  protectedOnly?: boolean;
}): Promise<Preparation> {
  const rejected = (reason: string): Preparation => ({ outcome: "rejected", reason });
  const parsed = WriteAsk.safeParse(args.ask);
  if (!parsed.success)
    return rejected(
      'invalid "write": give either {"catalog": "<item>@<version>"} or {"files": [{"path", "content"}]}',
    );
  const ask = parsed.data;

  let item: CatalogItem | null = null;
  let sources: Source[];
  if ("catalog" in ask) {
    const found = catalogSources(args.catalogDir, ask.catalog);
    if ("reason" in found) return rejected(found.reason);
    ({ item, sources } = found);
  } else {
    sources = ask.files.map((f) => ({ path: f.path, content: f.content, executable: false }));
  }

  const inScope = scopeMatcher(args.card);
  const problems: string[] = [];
  const seen = new Set<string>();
  const files: WriteRequestFile[] = [];
  for (const s of sources) {
    let problem = pathProblem(s.path, inScope, args.protectedOnly ?? true);
    if (!problem && seen.has(s.path.toLowerCase())) problem = "is listed twice";
    seen.add(s.path.toLowerCase());
    if (!problem) {
      const target = inspect(args.worktree, s.path);
      if ("problem" in target) problem = target.problem;
      else files.push({ path: s.path, current: target.current, proposed: s.content });
    }
    if (problem) problems.push(`${JSON.stringify(s.path)} ${problem}`);
  }
  if (problems.length > 0) return rejected(problems.join("; "));
  if (files.every((f) => f.current === f.proposed))
    return rejected("there is nothing to write: every file already has this content");

  if (item) {
    // A file may be replaced only if the project did not change it since it adopted it.
    const fallback = files.map((f) => adoptedTag(f.current ?? "")).find((t) => t?.name === item.name);
    const modified: WriteRequestFile[] = [];
    for (const f of files) {
      if (f.current === null || f.current === f.proposed) continue;
      const tag = adoptedTag(f.current) ?? fallback;
      const untouched =
        tag?.name === item.name && (await shippedAt(item, tag.version, f.path, f.current, f.proposed));
      if (!untouched) modified.push(f);
    }
    if (modified.length > 0)
      return {
        outcome: "conflict",
        item: `${item.name}@${item.version}`,
        paths: modified.map((f) => f.path),
        diff: await unifiedDiff(modified),
      };
  }

  const tag = item ? `${item.name}@${item.version}` : undefined;
  const diff = await unifiedDiff(files.filter((f) => f.current !== f.proposed));
  return {
    outcome: "ready",
    request: {
      id: randomUUID(),
      project: args.project,
      card: args.card.id,
      kind: item ? "catalog" : "content",
      label: tag ? `identical to ${tag}` : "written by the fang",
      ...(tag ? { item: tag } : {}),
      files,
      diff: diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n[truncated]` : diff,
    },
    executable: sources.filter((s) => s.executable).map((s) => s.path),
  };
}

/** Replace a file instead of writing into it, so a link planted at the target is never written through. */
function replace(file: string, content: string, mode: number): void {
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  writeFileSync(file, content, { flag: "wx" });
  chmodSync(file, mode);
}

/**
 * Write an approved request into the card's worktree and commit exactly those files on its branch. Nothing is
 * written if a target changed since the user saw it, and a failure restores what was there.
 */
export async function applyWrite(
  worktree: string,
  prepared: PreparedWrite,
  message: string,
): Promise<string[]> {
  const targets = prepared.request.files.map((f) => {
    const now = inspect(worktree, f.path);
    if ("problem" in now) throw new Error(`${f.path} ${now.problem}`);
    if (now.current !== f.current) throw new Error(`${f.path} changed after the request was made`);
    return { ...f, mode: now.mode };
  });
  const paths = targets.map((t) => t.path);
  const git = new Git(worktree);
  try {
    for (const t of targets) {
      const mode = prepared.executable.includes(t.path) ? 0o755 : (t.mode ?? 0o644);
      replace(join(worktree, t.path), t.proposed, mode);
    }
    // Forced: the user approved these files, even if the project ignores them.
    await git.run("--literal-pathspecs", "add", "-f", "--", ...paths);
    await git.run("--literal-pathspecs", "commit", "-m", message, "--", ...paths);
  } catch (e) {
    await git.tryRun("--literal-pathspecs", "reset", "-q", "--", ...paths);
    for (const t of targets) {
      if (t.current === null) rmSync(join(worktree, t.path), { force: true });
      else replace(join(worktree, t.path), t.current, t.mode ?? 0o644);
    }
    throw e;
  }
  return paths;
}

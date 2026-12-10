import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  type Stats,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { cp } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ProjectRegistry } from "@boros/shared";
import YAML from "yaml";
import { readConfig, writeConfig } from "../config/config";
import { Git } from "../git";
import { type BorosPaths, borosPaths, expandHome } from "../paths";
import { isMountPoint as realIsMountPoint, volumeOf } from "../volume/home";
import { plistPath } from "./install";

export const MOVE_USAGE = "boros move [--data-dir <dir>] [--dev-root <dir>]";

/** The folders `boros move` relocates; at least one is set. */
export interface MoveArgs {
  dataDir?: string;
  devRoot?: string;
}

/** `boros move`'s arguments; throws with the usage for anything else. */
export function parseMoveArgs(argv: string[]): MoveArgs {
  const out: MoveArgs = {};
  const fail = (problem: string): never => {
    throw new Error(`${problem}\nusage: ${MOVE_USAGE}`);
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const [flag, inline] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];
    if (flag !== "--data-dir" && flag !== "--dev-root") fail(`unknown argument: ${arg}`);
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) fail(`${flag} needs a folder`);
    if (flag === "--data-dir") out.dataDir = value;
    else out.devRoot = value;
  }
  if (!out.dataDir && !out.devRoot) fail("name the folder to move");
  return out;
}

/** Stops and starts the heart's service (launchd on macOS; a fake in tests). */
export interface ServiceController {
  stop: () => Promise<void>;
  start: () => Promise<void>;
}

export interface MoveDeps {
  /** The environment the paths are resolved from (BOROS_REPO_DIR, BOROS_SETTINGS_DIR…). */
  env: NodeJS.ProcessEnv;
  /** The config file (~/.config/boros/config.yaml) the move rewrites. */
  configFile: string;
  /** The user's home folder: the heart's launchd plist lives in its Library/LaunchAgents. */
  userHome: string;
  service: ServiceController;
  /** Runs `boros doctor` on the new locations; resolves to the number of problems. */
  doctor: (paths: BorosPaths) => Promise<number>;
  say: (line: string) => void;
  /** Folder that relative arguments are resolved from. */
  cwd?: string;
  /** Where macOS mounts volumes (tests). */
  volumes?: string;
  /** Whether a folder is the root of a mounted file system (tests). */
  isMountPoint?: (dir: string) => boolean;
  /** Copies a folder to its target (tests inject a faulty copy). */
  copy?: (from: string, to: string) => Promise<void>;
}

/** A card in progress, which keeps `boros move` from starting. */
export interface BusyCard {
  project: string;
  id: string;
}

export type MoveResult =
  | { status: "moved"; doctorProblems: number }
  /** Nothing was stopped or changed. */
  | { status: "refused"; problems: string[] }
  | { status: "busy"; cards: BusyCard[] }
  /** The heart was stopped, then started again on the old locations, with nothing changed. */
  | { status: "failed"; error: string };

/** One folder to move: `from` (as configured) and its real location both map to `to`. */
interface Move {
  name: "data folder" | "projects folder";
  from: string;
  to: string;
  aliases: string[];
}

/** Environment variables that override the config file, so a move would not take effect. */
const OVERRIDES: Record<Move["name"], string[]> = {
  "data folder": ["BOROS_HOME"],
  "projects folder": ["BOROS_DEV_ROOT", "BOROS_SETTINGS_DIR", "BOROS_PREY_DIR"],
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && rel !== child);
}

/** `text` with every absolute path under a moved folder pointing to its new location. */
export function relocateText(text: string, moves: { from: string; to: string }[]): string {
  let out = text;
  for (const m of moves) {
    if (m.from === m.to) continue;
    // A whole path segment only: /Dev never rewrites /Dev2.
    out = out.replace(new RegExp(`${escapeRegExp(m.from)}(?=$|[^A-Za-z0-9._-])`, "g"), m.to);
  }
  return out;
}

function pairs(moves: Move[]): { from: string; to: string }[] {
  // Longest first, so a folder's real location and an alias inside another moved folder resolve the right way.
  return moves
    .flatMap((m) => m.aliases.map((from) => ({ from, to: m.to })))
    .sort((a, b) => b.from.length - a.from.length);
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The nearest folder of `path` that exists. */
function existingAncestor(path: string): string {
  let p = path;
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  return p;
}

const special = (s: Stats) => s.isSocket() || s.isFIFO() || s.isBlockDevice() || s.isCharacterDevice();

/** The files (and links) under `dir` and their total size; sockets and pipes are not copied, so not counted. */
export function tally(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const path = join(d, entry);
      const s = lstatSync(path);
      if (s.isDirectory()) walk(path);
      else if (!special(s)) {
        files++;
        if (s.isFile()) bytes += s.size;
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

async function defaultCopy(from: string, to: string): Promise<void> {
  await cp(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    errorOnExist: true,
    force: false,
    // A clone on APFS: instant, and no extra space until a file changes.
    mode: constants.COPYFILE_FICLONE,
    filter: (src) => !special(lstatSync(src)),
  });
}

/** The cards in progress in the heart's database: their status, or a lease a running card holds. */
export function cardsInProgress(dbFile: string): BusyCard[] {
  if (!existsSync(dbFile)) return [];
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT project, id FROM cards WHERE status = 'in_progress' UNION SELECT project, card_id AS id FROM leases ORDER BY project, id",
      )
      .all();
    return rows.map((r) => ({ project: String(r.project), id: String(r.id) }));
  } finally {
    db.close();
  }
}

/** Problems with a target folder: it must be new (or empty), outside every moved folder, mounted and writable. */
function targetProblems(move: Move, all: Move[], deps: MoveDeps, needed: number): string[] {
  const { to, from, name } = move;
  if (!existsSync(from)) return [`the ${name} ${from} does not exist`];
  if (resolve(to) === resolve(from)) return [`the ${name} is already at ${to}`];
  for (const other of all) {
    if (inside(to, other.from) || inside(other.from, to) || other.aliases.some((a) => inside(to, a)))
      return [`${to} overlaps the ${other.name} ${other.from}: pick a folder outside it`];
    if (other !== move && (inside(to, other.to) || inside(other.to, to)))
      return [`${to} overlaps the new ${other.name} ${other.to}`];
  }
  if (existsSync(to) && (!lstatSync(to).isDirectory() || readdirSync(to).length > 0))
    return [`${to} already exists and is not an empty folder`];
  const ancestor = existingAncestor(to);
  const volume = volumeOf(join(realOrSelf(ancestor), relative(ancestor, to)), deps.volumes);
  if (volume && !(deps.isMountPoint ?? realIsMountPoint)(volume))
    return [`the volume ${volume} for ${to} is not mounted: mount it, then run the move again`];
  try {
    accessSync(ancestor, constants.W_OK);
  } catch {
    return [`${ancestor} is not writable, so ${to} cannot be created there`];
  }
  try {
    const fs = statfsSync(ancestor);
    const free = fs.bavail * fs.bsize;
    if (free < needed)
      return [
        `${to} needs ${Math.ceil(needed / 1e6)} MB but only ${Math.floor(free / 1e6)} MB are free there`,
      ];
  } catch (e) {
    return [`could not read the free space at ${ancestor}: ${e instanceof Error ? e.message : String(e)}`];
  }
  return [];
}

/** Files the switch changes, with their content before it, so a failed switch can put each back. */
class Journal {
  private readonly files = new Map<string, string | null>();
  private readonly undo: (() => Promise<void> | void)[] = [];

  save(file: string): void {
    if (!this.files.has(file)) this.files.set(file, existsSync(file) ? readFileSync(file, "utf8") : null);
  }

  onUndo(fn: () => Promise<void> | void): void {
    this.undo.push(fn);
  }

  /** Runs the undo steps (last first), then puts back every saved file. Returns what could not be restored. */
  async rollback(): Promise<string[]> {
    const problems: string[] = [];
    for (const fn of [...this.undo].reverse()) {
      try {
        await fn();
      } catch (e) {
        problems.push(e instanceof Error ? e.message : String(e));
      }
    }
    for (const [file, content] of this.files) {
      try {
        if (content === null) rmSync(file, { force: true });
        else writeFileSync(file, content);
      } catch (e) {
        problems.push(`could not restore ${file}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return problems;
  }
}

/** Rewrites projects.yaml's repository paths and commits it in boros-settings. Returns the new registry. */
async function switchProjects(file: string, moves: { from: string; to: string }[], journal: Journal) {
  if (!existsSync(file)) return [];
  const registry = ProjectRegistry.parse(YAML.parse(readFileSync(file, "utf8")) ?? { projects: [] });
  const projects = registry.projects.map((p) => ({
    ...p,
    repos: p.repos.map((r) => ({ ...r, path: relocateText(r.path, moves) })),
  }));
  const changed = projects.some((p, i) =>
    p.repos.some((r, j) => r.path !== registry.projects[i]?.repos[j]?.path),
  );
  if (!changed) return projects;
  journal.save(file);
  writeFileSync(file, YAML.stringify(ProjectRegistry.parse({ projects })));
  const repo = dirname(file);
  if (existsSync(join(repo, ".git"))) {
    const git = new Git(repo);
    const head = await git.tryRun("rev-parse", "--verify", "HEAD");
    await git.run("add", "projects.yaml");
    await git.run("commit", "-m", "chore: move boros folders", "--", "projects.yaml");
    journal.onUndo(async () => {
      // Back to the commit before; the file itself is restored by the journal.
      if (head.ok) await git.run("reset", "-q", head.out);
      else await git.run("update-ref", "-d", "HEAD");
    });
  }
  return projects;
}

/** Rewrites absolute paths in the database's key-value store (the folders of resumable sessions…). */
function switchDatabase(dbFile: string, moves: { from: string; to: string }[], journal: Journal): number {
  if (!existsSync(dbFile)) return 0;
  const db = new DatabaseSync(dbFile);
  try {
    const before = new Map<string, string>();
    for (const m of moves) {
      for (const row of db.prepare("SELECT key, value FROM kv WHERE instr(value, ?) > 0").all(m.from))
        before.set(String(row.key), String(row.value));
    }
    const update = db.prepare("UPDATE kv SET value = ? WHERE key = ?");
    const write = (values: Iterable<[string, string]>) => {
      db.exec("BEGIN");
      try {
        for (const [key, value] of values) update.run(value, key);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    };
    const after = [...before].map(([k, v]): [string, string] => [k, relocateText(v, moves)]);
    write(after.filter(([k, v]) => before.get(k) !== v));
    journal.onUndo(() => {
      const undoDb = new DatabaseSync(dbFile);
      try {
        const restore = undoDb.prepare("UPDATE kv SET value = ? WHERE key = ?");
        undoDb.exec("BEGIN");
        for (const [key, value] of before) restore.run(value, key);
        undoDb.exec("COMMIT");
      } finally {
        undoDb.close();
      }
    });
    return after.filter(([k, v]) => before.get(k) !== v).length;
  } finally {
    db.close();
  }
}

/** Points every project repository and its worktrees back at each other (`git worktree repair`). */
async function switchWorktrees(
  repos: string[],
  moves: { from: string; to: string }[],
  journal: Journal,
): Promise<number> {
  let repaired = 0;
  for (const repo of repos) {
    const admin = join(repo, ".git", "worktrees");
    if (!existsSync(admin) || !lstatSync(join(repo, ".git")).isDirectory()) continue;
    const worktrees: string[] = [];
    for (const id of readdirSync(admin)) {
      const gitdir = join(admin, id, "gitdir");
      if (!existsSync(gitdir)) continue;
      // gitdir holds the worktree's .git file, absolute (or relative to the admin folder).
      const recorded = readFileSync(gitdir, "utf8").trim();
      const dotGit = relocateText(resolve(join(admin, id), recorded), moves);
      const worktree = dirname(dotGit);
      if (!existsSync(worktree)) continue;
      journal.save(gitdir);
      journal.save(dotGit);
      worktrees.push(worktree);
    }
    if (worktrees.length === 0) continue;
    const r = await new Git(repo).tryRun("worktree", "repair", ...worktrees);
    if (!r.ok) throw new Error(`git worktree repair in ${repo} failed: ${r.out}`);
    repaired += worktrees.length;
  }
  return repaired;
}

/**
 * `boros move`: relocates the data folder and/or the projects folder. It refuses while a card is in progress, or when
 * a target is unusable (exists, not mounted, not writable, too small), before stopping anything. Otherwise it stops
 * the heart, copies and verifies each folder, then switches the config file, projects.yaml (committed), the paths in
 * the database, the git worktree links and the heart's plist, and starts the heart. A failure before the switch removes
 * the copies; a failure during it restores every switched file; both start the heart again on the old locations. The
 * old folders are never deleted.
 */
export async function move(args: MoveArgs, deps: MoveDeps): Promise<MoveResult> {
  const say = deps.say;
  const cwd = deps.cwd ?? process.cwd();
  const env = { ...deps.env, BOROS_CONFIG: deps.configFile };
  const paths = borosPaths(env);
  const target = (p: string) => resolve(cwd, expandHome(p.trim()));
  const moves: Move[] = [];
  if (args.dataDir) {
    const from = resolve(paths.home);
    moves.push({
      name: "data folder",
      from,
      to: target(args.dataDir),
      aliases: [...new Set([from, realOrSelf(from)])],
    });
  }
  if (args.devRoot) {
    const from = resolve(paths.devRoot);
    moves.push({
      name: "projects folder",
      from,
      to: target(args.devRoot),
      aliases: [...new Set([from, realOrSelf(from)])],
    });
  }

  const refused = (problems: string[]): MoveResult => {
    for (const p of problems) say(`  [fail] ${p}`);
    say("Nothing was changed.");
    return { status: "refused", problems };
  };
  const overridden = moves.flatMap((m) =>
    OVERRIDES[m.name]
      .filter((k) => deps.env[k])
      .map((k) => `${k} is set, so the config file cannot move the ${m.name}: unset it first`),
  );
  if (overridden.length > 0) return refused(overridden);
  // A folder left behind inside a moved one would be copied but still configured at its old place.
  if (args.devRoot && !args.dataDir && inside(resolve(paths.home), resolve(paths.devRoot)))
    return refused([`the data folder ${paths.home} is inside the projects folder: move both together`]);
  if (args.dataDir && !args.devRoot && inside(resolve(paths.devRoot), resolve(paths.home)))
    return refused([`the projects folder ${paths.devRoot} is inside the data folder: move both together`]);

  const busy = cardsInProgress(paths.db);
  if (busy.length > 0) {
    say("  [fail] cards are in progress: wait until they finish (or bask), then run the move again:");
    for (const c of busy) say(`         ${c.project}/${c.id}`);
    say("Nothing was changed.");
    return { status: "busy", cards: busy };
  }

  const sizes = new Map<Move, { files: number; bytes: number }>();
  for (const m of moves) if (existsSync(m.from)) sizes.set(m, tally(m.from));
  const problems = moves.flatMap((m) => targetProblems(m, moves, deps, sizes.get(m)?.bytes ?? 0));
  if (problems.length > 0) return refused(problems);

  say("Stopping the heart");
  await deps.service.stop();
  const created: string[] = [];
  const removeCopies = () => {
    for (const dir of created) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  const restart = async (error: string): Promise<MoveResult> => {
    say(`  [fail] ${error}`);
    say("Starting the heart again on the old locations; nothing else was changed.");
    try {
      await deps.service.start();
    } catch (e) {
      say(`  [fail] the heart did not start: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { status: "failed", error };
  };

  // Copy and verify: nothing outside the targets changes yet.
  try {
    // A card that started between the check and the stop.
    const late = cardsInProgress(paths.db);
    if (late.length > 0)
      throw new Error(
        `a card started before the heart stopped: ${late.map((c) => `${c.project}/${c.id}`).join(", ")}`,
      );
    for (const m of moves) {
      const before = tally(m.from);
      say(
        `Copying the ${m.name} ${m.from} to ${m.to} (${before.files} files, ${Math.ceil(before.bytes / 1e6)} MB)`,
      );
      created.push(m.to);
      await (deps.copy ?? defaultCopy)(m.from, m.to);
      const after = tally(m.to);
      if (after.files !== before.files || after.bytes !== before.bytes)
        throw new Error(
          `the copy of ${m.from} differs: ${after.files} files and ${after.bytes} bytes, expected ${before.files} and ${before.bytes}`,
        );
      if (m.name === "data folder" && existsSync(join(m.from, "state.db"))) {
        const db = new DatabaseSync(join(m.to, "state.db"));
        try {
          const rows = db.prepare("PRAGMA integrity_check").all();
          const result = rows.map((r) => String(r.integrity_check)).join("; ");
          if (result !== "ok") throw new Error(`the copy of state.db fails its integrity check: ${result}`);
        } finally {
          db.close();
        }
      }
      say(`  [ok]   ${m.to}: ${after.files} files, ${after.bytes} bytes, as the original`);
    }
  } catch (e) {
    removeCopies();
    return restart(e instanceof Error ? e.message : String(e));
  }

  // The switch: every file it changes is journaled, so a failure puts each back.
  const journal = new Journal();
  const rewrites = pairs(moves);
  let newPaths: BorosPaths;
  try {
    journal.save(deps.configFile);
    const config = readConfig(deps.configFile);
    const data = moves.find((m) => m.name === "data folder");
    const dev = moves.find((m) => m.name === "projects folder");
    writeConfig(deps.configFile, {
      ...config,
      ...(data ? { dataDir: data.to } : {}),
      ...(dev ? { devRoot: dev.to } : {}),
    });
    say(`  [ok]   config ${deps.configFile}`);
    newPaths = borosPaths(env);

    const projects = await switchProjects(newPaths.projectsFile, rewrites, journal);
    say(`  [ok]   project repositories in ${newPaths.projectsFile}`);
    const keys = switchDatabase(newPaths.db, rewrites, journal);
    say(`  [ok]   ${keys} path(s) in the database`);
    const repos = [...new Set(projects.flatMap((p) => p.repos.map((r) => r.path)))];
    const linked = await switchWorktrees(repos, rewrites, journal);
    say(`  [ok]   ${linked} git worktree link(s) repaired`);
    const plist = plistPath(deps.userHome);
    if (existsSync(plist)) {
      const before = readFileSync(plist, "utf8");
      const after = relocateText(before, rewrites);
      if (after !== before) {
        journal.save(plist);
        writeFileSync(plist, after);
      }
      say(`  [ok]   launchd agent ${plist}`);
    }
    say("Starting the heart");
    await deps.service.start();
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const left = await journal.rollback();
    for (const p of left) say(`  [fail] ${p}`);
    say("Every switched file was restored.");
    removeCopies();
    // The heart may have started on the new locations before failing: restart it on the old ones.
    await deps.service
      .stop()
      .catch((e: unknown) =>
        say(`  [warn] could not stop the heart: ${e instanceof Error ? e.message : String(e)}`),
      );
    return restart(error);
  }

  const problemsLeft = await deps.doctor(newPaths);
  say("\nboros moved. The old folders are kept; once boros works from the new ones, delete them yourself:");
  for (const m of moves) say(`  rm -rf '${m.from.replaceAll("'", "'\\''")}'`);
  return { status: "moved", doctorProblems: problemsLeft };
}

import { posix } from "node:path";
import type { Git } from "../git";

/**
 * The code the session supervisor surely runs (ADR 0058): its own package and the heart's runtime adapters it hosts.
 * The modules they import (shared schemas, the sandbox policy, settings…) are found from the entry's imports, see
 * `supervisorModules`. A change to any of them reaches the supervisor only when it restarts. A protocol change is one
 * of them (`protocol.ts`).
 */
export const SUPERVISOR_PATHS = [
  "apps/supervisor/src/",
  "apps/heart/src/runtimes/",
  "apps/heart/src/paths.ts",
];

/** The file the supervisor process starts from (see runtimes/supervisor-process.ts). */
export const SUPERVISOR_ENTRY = "apps/heart/src/runtimes/supervisor-process.ts";

const PROTOCOL_FILE = "apps/supervisor/src/protocol.ts";

/** Workspace packages the supervisor may import by name, and their folders. */
const WORKSPACE: Readonly<Record<string, string>> = {
  "@boros/shared": "packages/shared",
  "@boros/supervisor": "apps/supervisor",
};

/** Reads a repository file (path from the root), or null when it does not exist. */
export type ReadFile = (path: string) => Promise<string | null>;

/**
 * Module specifiers a source loads at run time: static imports and re-exports (not `import type` / `export type`,
 * which are erased) and dynamic `import("…")`.
 */
export function runtimeImports(source: string): string[] {
  const found: string[] = [];
  const statement = /\b(import|export)\s+(type\s+)?([^;'"]*?\bfrom\s+)?["']([^"']+)["']/g;
  for (const m of source.matchAll(statement)) {
    if (m[2]) continue;
    // `export const x = "…"` and the like are not module statements.
    if (m[1] === "export" && !m[3]) continue;
    const spec = m[4];
    if (spec) found.push(spec);
  }
  for (const m of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) if (m[1]) found.push(m[1]);
  return found;
}

async function resolveModule(read: ReadFile, from: string, spec: string): Promise<string | null> {
  let base: string;
  if (spec.startsWith(".")) base = posix.normalize(posix.join(posix.dirname(from), spec));
  else {
    const name = Object.keys(WORKSPACE).find((n) => spec === n || spec.startsWith(`${n}/`));
    if (!name) return null; // a dependency: its changes are dependency changes
    const dir = WORKSPACE[name] ?? "";
    if (spec === name) {
      const manifest = await read(`${dir}/package.json`);
      let entry = "./src/index.ts";
      try {
        const parsed: unknown = manifest ? JSON.parse(manifest) : null;
        const exports = (parsed as { exports?: Record<string, unknown> } | null)?.exports?.["."];
        if (typeof exports === "string") entry = exports;
      } catch {
        // An unreadable manifest: the usual entry.
      }
      return posix.normalize(posix.join(dir, entry));
    }
    base = posix.join(dir, "src", spec.slice(name.length + 1));
  }
  const stem = base.replace(/\.(js|ts)$/, "");
  for (const candidate of [`${stem}.ts`, `${stem}/index.ts`, base])
    if ((await read(candidate)) !== null) return candidate;
  return null;
}

/** Every repository file the supervisor process loads, following the run-time imports from its entry. */
export async function supervisorModules(read: ReadFile, entry = SUPERVISOR_ENTRY): Promise<Set<string>> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    const source = await read(file);
    if (source === null) continue;
    seen.add(file);
    for (const spec of runtimeImports(source)) {
      const resolved = await resolveModule(read, file, spec);
      if (resolved && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

function isSupervisorCode(file: string): boolean {
  return !file.endsWith(".test.ts") && SUPERVISOR_PATHS.some((p) => file.startsWith(p));
}

/**
 * A change of dependencies: the update runs `pnpm install`, which replaces `node_modules` under the running supervisor
 * (the runtimes' SDKs and CLIs it starts sessions from), so it must restart onto them.
 */
export function isDependencyChange(file: string): boolean {
  return file === "pnpm-lock.yaml" || file === "package.json" || file.endsWith("/package.json");
}

/** A numeric constant of protocol.ts (`export const NAME = 3;`), or null when the file does not declare it. */
function protocolConstant(source: string, name: string): number | null {
  const m = new RegExp(`export const ${name} = (\\d+);`).exec(source);
  return m ? Number(m[1]) : null;
}

function readAt(git: Git, rev: string): ReadFile {
  return async (path) => {
    const r = await git.tryRun("show", `${rev}:${path}`);
    return r.ok ? r.out : null;
  };
}

/**
 * Whether updating boros from commit `from` to `to` replaces the running session supervisor: the code it runs changed
 * (any module it loads at either commit, its protocol included), the dependencies changed (the update installs them
 * under it), or the new heart no longer speaks the protocol of the supervisor that runs now. Anything else is a
 * heart-only update: the supervisor and its sessions keep running across the heart's restart.
 */
export async function replacesSupervisor(
  git: Git,
  from: string,
  to: string,
  runningProtocol: () => Promise<number>,
): Promise<boolean> {
  const changed = (await git.run("diff", "--name-only", from, to)).split("\n").filter(Boolean);
  if (changed.some((f) => isSupervisorCode(f) || isDependencyChange(f))) return true;
  // The modules the running supervisor loaded (at `from`) and those the next one would load (at `to`).
  const loaded = await supervisorModules(readAt(git, from));
  for (const file of await supervisorModules(readAt(git, to))) loaded.add(file);
  if (changed.some((f) => loaded.has(f))) return true;
  const source = await git.tryRun("show", `${to}:${PROTOCOL_FILE}`);
  const oldest = source.ok ? protocolConstant(source.out, "OLDEST_PROTOCOL") : null;
  if (oldest === null) return false;
  // No supervisor answers: none runs sessions that the update could cut.
  const running = await runningProtocol().catch(() => null);
  return running !== null && running < oldest;
}

/**
 * Why moving the heart from main to the release checkout at `rev` restarts the agent sessions, or null when the
 * running supervisor keeps them. The move installs into the release checkout, never under the supervisor, so only the
 * protocol matters: the new heart attaches to any supervisor whose protocol it speaks.
 */
export async function moveRestartsSessions(
  git: Git,
  rev: string,
  runningProtocol: () => Promise<number>,
): Promise<string | null> {
  // No supervisor answers: none runs sessions that the move could cut.
  const running = await runningProtocol().catch(() => null);
  if (running === null) return null;
  const source = await git.tryRun("show", `${rev}:${PROTOCOL_FILE}`);
  const oldest = source.ok ? protocolConstant(source.out, "OLDEST_PROTOCOL") : null;
  const newest = source.ok ? protocolConstant(source.out, "PROTOCOL_VERSION") : null;
  if (oldest === null || newest === null) return `boros cannot read which supervisor protocol ${rev} speaks`;
  if (running >= oldest && running <= newest) return null;
  const speaks = oldest === newest ? `${oldest}` : `${oldest} to ${newest}`;
  return `the running session supervisor speaks protocol ${running}, and the heart of ${rev} speaks ${speaks}`;
}

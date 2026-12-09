import type { Git } from "../git";

/**
 * The code the session supervisor runs (ADR 0052): its own package and the heart's runtime adapters it hosts. A change
 * there reaches the supervisor only when it restarts. A protocol change is one of them (`protocol.ts`).
 */
export const SUPERVISOR_PATHS = [
  "apps/supervisor/src/",
  "apps/heart/src/runtimes/",
  "apps/heart/src/paths.ts",
];

const PROTOCOL_FILE = "apps/supervisor/src/protocol.ts";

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

/**
 * Whether updating boros from commit `from` to `to` replaces the running session supervisor: the code it runs changed
 * (its protocol included), the dependencies changed (the update installs them under it), or the new heart no longer
 * speaks the protocol of the supervisor that runs now. Anything else
 * is a heart-only update: the supervisor and its sessions keep running across the heart's restart.
 */
export async function replacesSupervisor(
  git: Git,
  from: string,
  to: string,
  runningProtocol: () => Promise<number>,
): Promise<boolean> {
  const changed = (await git.run("diff", "--name-only", from, to)).split("\n").filter(Boolean);
  if (changed.some((f) => isSupervisorCode(f) || isDependencyChange(f))) return true;
  const source = await git.tryRun("show", `${to}:${PROTOCOL_FILE}`);
  const oldest = source.ok ? protocolConstant(source.out, "OLDEST_PROTOCOL") : null;
  if (oldest === null) return false;
  // No supervisor answers: none runs sessions that the update could cut.
  const running = await runningProtocol().catch(() => null);
  return running !== null && running < oldest;
}

import type { Examinable, RunRequest, VendorRuntime } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import type { ClaudeQuota } from "@boros/runtime-claude";

/** What boros has of one runtime. Each part is loaded only when it is asked for. */
export type RuntimeParts = {
  /** The adapter that carries out a run. */
  readonly runtime: () => Promise<VendorRuntime>;
  /** What reads the quota of the runtime without spending any of it, when it has limits by plan. */
  readonly quota?: () => Promise<Pick<ClaudeQuota, "read">>;
  /** What looks at what the runtime needs outside boros: its program, and its sign-in. One that needs nothing has none. */
  readonly checkup?: () => Promise<Examinable>;
  /** Said of a runtime whose runs are held in the sandbox, and refused where the sandbox cannot run. */
  readonly sandboxed?: boolean;
};

export type Runtimes = Readonly<Record<string, RuntimeParts>>;

/** The one reader of the quota of Claude in this process, so that readings asked together share a program. */
let claudeQuota: Promise<ClaudeQuota> | undefined;

/**
 * The runtimes by the name that a route gives them. This is the only place where such a name
 * becomes an adapter: the process of a run and the reading of the quota both look here.
 */
export const RUNTIMES: Runtimes = {
  claude: {
    runtime: async () => new (await import("@boros/runtime-claude")).ClaudeRuntime(),
    quota: () => {
      claudeQuota ??= import("@boros/runtime-claude").then((claude) => new claude.ClaudeQuota());
      return claudeQuota;
    },
    checkup: async () => new (await import("@boros/runtime-claude")).ClaudeCheckup(),
    sandboxed: true,
  },
  scripted: {
    runtime: async () => new (await import("@boros/runtime-scripted")).ScriptedRuntime(),
  },
};

/** What stands in for a runtime that does not exist: its run fails, and says which ones there are. */
function unknown(request: RunRequest): VendorRuntime {
  const known = Object.keys(RUNTIMES).join(", ");
  const why = `There is no runtime named ${request.route.runtime}. The ones that exist are: ${known}.`;
  return { start: async () => ({ ending: { kind: "failed", why }, usage: NO_USAGE }) };
}

/** The runtime that the route of a request names. */
export function runtimeFor(request: RunRequest): VendorRuntime | Promise<VendorRuntime> {
  return RUNTIMES[request.route.runtime]?.runtime() ?? unknown(request);
}

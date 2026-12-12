import { z } from "zod";
import { envName } from "./fields";

export const RuntimeConfig = z.object({
  enabled: z.boolean(),
  tiers: z.object({ reasoning: z.string(), standard: z.string(), fast: z.string() }),
  /** Models offered for a role besides the tiers' own (aliases or full ids the runtime accepts). */
  models: z.array(z.string().trim().min(1)).optional(),
  /**
   * The subscription plan, as the user names it (e.g. `max-20x`); empty = not said. Changing it tells boros the
   * limits changed: the runtime's quota readings are cleared until the next one.
   */
  plan: z.string().trim().optional(),
});

/**
 * The Agent Client Protocol runtime: the agent's command and what its own process needs besides the session's
 * policy. Its commands run under boros's OS sandbox, like every other runtime's.
 */
export const AcpRuntimeConfig = RuntimeConfig.extend({
  /** The agent's command and arguments (OpenCode: `[opencode, acp]`). */
  command: z.array(z.string().trim().min(1)).min(1),
  /** Folders the agent process writes for its own state (sessions, logs, caches); `~` is the home folder. */
  stateDirs: z.array(z.string().trim().min(1)),
  /** Domains the agent itself reaches (its model provider), besides the session's own allowed domains. */
  domains: z.array(z.string().trim().min(1)),
  /** Environment variables the agent process gets (OpenCode: OPENCODE_CONFIG_CONTENT to make it ask permission). */
  env: z.record(envName, z.string()),
});
export type AcpRuntimeConfig = z.infer<typeof AcpRuntimeConfig>;

/** The ACP runtime when a settings file predates it: off, with OpenCode's command. */
const ACP_DEFAULT: AcpRuntimeConfig = {
  enabled: false,
  tiers: { reasoning: "default", standard: "default", fast: "default" },
  command: ["opencode", "acp"],
  stateDirs: [],
  domains: [],
  env: {},
};

/** `runtimes`: each agent runtime, whether it is on and the models of its tiers. */
export const runtimesSection = z.object({
  claude: RuntimeConfig,
  codex: RuntimeConfig,
  fake: RuntimeConfig,
  acp: AcpRuntimeConfig.default(ACP_DEFAULT),
});

import type { RunRequest } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { runAsJob, type StoppableRuntime } from "@boros/runtime-process";

/**
 * The entry point of the process that carries out one run: `node runner-main.ts <folder of the run>`.
 * This is where the name of a runtime in a route becomes an adapter. Each adapter is loaded only
 * when a run asks for it.
 */
const RUNTIMES: Readonly<Record<string, () => Promise<StoppableRuntime>>> = {
  claude: async () => new (await import("@boros/runtime-claude")).ClaudeRuntime(),
  codex: async () => new (await import("@boros/runtime-codex")).CodexRuntime(),
  scripted: async () => new (await import("@boros/runtime-scripted")).ScriptedRuntime(),
};

function unknown(request: RunRequest): StoppableRuntime {
  const known = Object.keys(RUNTIMES).join(", ");
  const why = `There is no runtime named ${request.route.runtime}. The ones that exist are: ${known}.`;
  return { start: async () => ({ ending: { kind: "failed", why }, usage: NO_USAGE }) };
}

await runAsJob(
  process.argv.at(-1) ?? "",
  (request) => RUNTIMES[request.route.runtime]?.() ?? unknown(request),
);

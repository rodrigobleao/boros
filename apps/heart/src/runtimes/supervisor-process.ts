import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeId } from "@boros/shared";
import {
  connectTo,
  type HeartTools,
  type HostedRuntime,
  listen,
  type SupervisorClient,
  SupervisorHost,
} from "@boros/supervisor";
import { actionTools } from "../heart/action-tools";
import { inspectorTools, rescueHistoryTools } from "../inspector/registry";
import type { InspectorContext, InspectorTool } from "../inspector/types";
import { borosPaths } from "../paths";
import { SettingsStore, settingsPaths } from "../settings/store";
import { watchCatalogue } from "../watches/tools";
import { AcpAdapter } from "./acp";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import { FakeAdapter } from "./fake";
import { WireOptionsSchema } from "./supervised";
import type { RuntimeAdapter } from "./types";

/** The supervisor's socket, in the state folder. */
export function supervisorSocket(home: string): string {
  return join(home, "supervisor.sock");
}

/**
 * Only the tools' names, descriptions and inputs are read here: their handlers, the only readers of the context, are
 * replaced by calls to the heart.
 */
const NO_CONTEXT = new Proxy(
  {},
  {
    get: () => {
      throw new Error("inspector tools run in the heart, not in the session supervisor");
    },
  },
) as InspectorContext;

const NO_RUN = (): Promise<string> =>
  Promise.reject(new Error("action tools run in the heart, not in the supervisor"));

/**
 * The rescue round's history tool, described only: its handler is replaced by a call to the heart, the one that holds
 * the database and the card's scope, so the database given here is never read.
 */
function rescueHistoryCatalog(): InspectorTool[] {
  const db = new Proxy(
    {},
    {
      get: () => {
        throw new Error("the rescue history is read in the heart, not in the session supervisor");
      },
    },
  ) as InspectorContext["db"];
  return rescueHistoryTools({ db, project: "supervisor" }, "catalog");
}

/**
 * The inspector tools the heart named, as this supervisor's code describes them, each answered by the attached heart
 * (ADR 0058). A name this code does not know (a newer heart) is left out: the agent is never offered a tool it cannot
 * describe.
 */
export function relayedInspector(names: string[], heart: HeartTools): InspectorTool[] {
  return [
    ...inspectorTools(NO_CONTEXT),
    ...actionTools(NO_RUN),
    ...rescueHistoryCatalog(),
    ...watchCatalogue(),
  ]
    .filter((t) => names.includes(t.name))
    .map((t) => ({ ...t, handler: (input: unknown) => heart.call(t.name, input) }));
}

/** A runtime adapter as the supervisor hosts it: the heart's options are checked before a session starts. */
export function hosted(adapter: RuntimeAdapter): HostedRuntime {
  return {
    start: (options, heart) => {
      const { inspectorTools: names, ...opts } = WireOptionsSchema.parse(options);
      return adapter.start({
        ...opts,
        ...(names && names.length > 0 ? { inspector: relayedInspector(names, heart) } : {}),
      });
    },
  };
}

/**
 * Connect to the running supervisor, starting one first when none answers. The supervisor runs detached in its own
 * process group, so neither the heart's exit nor launchd stopping the heart's job stops it.
 */
export async function ensureSupervisor(opts: {
  home: string;
  logs: string;
  log: (message: string) => void;
  /** How long to wait for a new supervisor to answer. */
  waitMs?: number;
}): Promise<SupervisorClient> {
  const socket = supervisorSocket(opts.home);
  try {
    return await connectTo(socket);
  } catch {
    // Nothing answers: start one below.
  }
  mkdirSync(opts.logs, { recursive: true });
  const out = openSync(join(opts.logs, "supervisor.log"), "a");
  try {
    const child = spawn(join(import.meta.dirname, "../../node_modules/.bin/tsx"), [import.meta.filename], {
      cwd: join(import.meta.dirname, "../.."),
      detached: true,
      stdio: ["ignore", out, out],
      env: process.env,
    });
    child.unref();
    opts.log(`started the session supervisor (pid ${child.pid ?? "unknown"})`);
  } finally {
    closeSync(out);
  }
  const deadline = Date.now() + (opts.waitMs ?? 15_000);
  let last: unknown = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      return await connectTo(socket);
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`the session supervisor did not answer on ${socket}: ${String(last)}`);
}

/** The supervisor process: hosts the runtimes' sessions on the socket until it is told to stop. */
export async function runSupervisor(): Promise<void> {
  const paths = borosPaths();
  const socket = supervisorSocket(paths.home);
  // Never take the socket from a supervisor that is still running: its sessions would be orphaned.
  const running = await connectTo(socket).catch(() => null);
  if (running) {
    running.close();
    console.error(`a session supervisor already answers on ${socket}`);
    process.exit(0);
  }
  const settings = new SettingsStore(settingsPaths(paths.settingsRepo, paths.brain));
  const runtimes: Record<RuntimeId, RuntimeAdapter> = {
    // A refusal's reset clock time is read with the grace the settings give, when the refusal comes (FIX-253).
    claude: new ClaudeAdapter(paths.mounts, () => settings.get().feast.quotaResetGraceMinutes),
    codex: new CodexAdapter(),
    fake: new FakeAdapter(),
    // The ACP agent's command comes from the settings, read when a session starts.
    acp: new AcpAdapter({ config: () => settings.get().runtimes.acp }),
  };
  const host = new SupervisorHost({
    runtimes: Object.fromEntries(Object.entries(runtimes).map(([id, a]) => [id, hosted(a)])),
    version: process.env.npm_package_version ?? "dev",
    log: (m) => console.error(m),
    // A release replaces it: the next heart starts the new supervisor.
    onShutdown: () => {
      console.error("session supervisor: told to shut down by the heart");
      server.close();
      process.exit(0);
    },
  });
  const server = await listen(host, socket);
  console.error(`session supervisor ${process.pid} on ${socket} (protocol ${host.protocol})`);
  const stop = () => {
    host.stop();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (import.meta.url === `file://${process.argv[1]}`) void runSupervisor();

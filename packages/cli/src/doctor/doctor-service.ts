import type { Examinable, Finding, Installed, ProjectConfig } from "@boros/application";
import {
  type Agent,
  agentOf,
  type Machine,
  type ServiceState,
  SUPPORTED_PLATFORM,
  stateOf,
  thisMachine,
} from "../service/service.ts";

/** What the owner reads when the service has ended: the file that says why. */
const READ_THE_LOG =
  "Read service.log in the data folder that the service was installed with, which says why it ended.";

/** Why the service cannot be given a variable that a project names, and what the owner can do instead. */
const CANNOT_CARRY =
  "The service of boros is started only with what its file carries, and `boros service install` does not write the secrets of a project there, since any program of yours can read that file. Remove the service with `boros service remove` and start boros by hand with `boros serve` from a terminal where the variable is set, or take `notices.secretVariable` out of the project file to send its notices unsigned.";

const NOT_THROUGH_LAUNCHER =
  "The installed service starts boros itself, and not through the launcher that `boros service install` puts in the data folder: when a version that boros takes does not work, nothing goes back by itself.";

const INSTALL_AGAIN = "Run `boros service install` again with the same options.";

/** A variable of the environment that boros reads when it works, and the projects that name it. */
type Named = { readonly variable: string; readonly projects: readonly string[] };

/**
 * The variables of the environment that the projects name, in the order of the projects and each
 * once. A field of a project that comes to name a variable is added here, and only here.
 */
function variablesNamed(projects: readonly ProjectConfig[]): Named[] {
  const named = new Map<string, string[]>();
  for (const project of projects) {
    for (const variable of [project.notices?.secretVariable]) {
      if (variable !== undefined) named.set(variable, [...(named.get(variable) ?? []), project.id]);
    }
  }
  return [...named].map(([variable, ids]) => ({ variable, projects: ids }));
}

/** How an installed service is, in one sentence. */
function howItIs(state: Exclude<ServiceState, { status: "absent" }>): string {
  if (state.status === "stopped") return "The service is installed and is not running.";
  const as = state.pid === undefined ? "" : `, as process ${state.pid}`;
  return `The service is installed and running${as}.`;
}

function warnOfServiceWithoutLauncher(name: string, { file, startsThroughLauncher }: Agent): Finding[] {
  if (startsThroughLauncher) return [];
  return [{ name, status: "warn", seen: NOT_THROUGH_LAUNCHER, advice: INSTALL_AGAIN, where: file }];
}

/**
 * The service of the system that keeps boros serving: installed or not, running or not, as `boros
 * service status` knows it, and whether its file carries the variables that the projects name. Only
 * macOS has one. A service that is not installed is no fault: boros works when it is started by hand.
 */
export class ServiceCheckup implements Examinable {
  readonly about = "service";
  private readonly machine: Machine;

  constructor(machine: Machine = thisMachine()) {
    this.machine = machine;
  }

  async examine(installed: Installed): Promise<Finding[]> {
    const name = this.about;
    if (this.machine.platform !== SUPPORTED_PLATFORM) {
      const seen = `The service of boros is for macOS, and this system is ${this.machine.platform}: here boros works when it is started by hand, or by a service of your own making.`;
      return [{ name, status: "absent", seen }];
    }
    const state = stateOf(this.machine);
    if (state.status === "absent") {
      const seen = "The service is not installed: boros works when it is started by hand.";
      return [{ name, status: "absent", seen }];
    }
    const agent = agentOf(this.machine);
    const warnings = warnOfServiceWithoutLauncher(name, agent);
    const missing = variablesNamed(installed.projects).filter(
      ({ variable }) => !agent.variables.includes(variable),
    );
    const how = howItIs(state);
    if (missing.length > 0) {
      const which = missing.map(({ variable, projects }) => `${variable} (named by ${projects.join(", ")})`);
      const seen = `${how} Its file does not carry variables that projects name, so the service is started without them: ${which.join(", ")}.`;
      const advice = state.status === "running" ? CANNOT_CARRY : `${READ_THE_LOG} ${CANNOT_CARRY}`;
      return [{ name, status: "wrong", seen, advice, where: agent.file }, ...warnings];
    }
    if (state.status === "running") return [{ name, status: "ok", seen: how }, ...warnings];
    return [
      {
        name,
        status: "wrong",
        seen: how,
        advice: `${READ_THE_LOG} Then run \`boros service install\` again with the same options.`,
      },
      ...warnings,
    ];
  }
}

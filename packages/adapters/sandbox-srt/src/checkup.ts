import type { Examinable, Finding, Installed, Isolation } from "@boros/application";
import {
  ABOUT_SANDBOX,
  addWarningsOfSystem,
  findingsOfSandboxLook,
  NEVER_UNFENCED,
} from "./look-findings.ts";
import { lookAtSandbox, type SandboxLook } from "./sandbox-look.ts";

/** What the Sandbox Runtime says of this system: what it lacks to hold a command, and what it does less well. */
export type SandboxNeeds = { readonly errors: readonly string[]; readonly warnings: readonly string[] };

/**
 * Asks the Sandbox Runtime whether this system has what it needs. It looks for the programs of the
 * system and runs nothing in a sandbox. The library is loaded only when it is asked.
 */
async function needsOfThisSystem(): Promise<SandboxNeeds> {
  const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
  return SandboxManager.checkDependencies();
}

/**
 * The sandbox that holds the shell of an agent and the commands of the gates: whether this system
 * can run it, and whether anything here is held in it. `fenced` names the runtimes whose runs are
 * held in the sandbox and refused without it.
 */
export class SandboxCheckup implements Examinable {
  readonly about = ABOUT_SANDBOX;
  private readonly fenced: readonly string[];
  private readonly needs: () => Promise<SandboxNeeds>;
  private readonly look: (isolation: Isolation) => Promise<SandboxLook>;

  constructor(
    fenced: readonly string[],
    needs: () => Promise<SandboxNeeds> = needsOfThisSystem,
    look: (isolation: Isolation) => Promise<SandboxLook> = lookAtSandbox,
  ) {
    this.fenced = fenced;
    this.needs = needs;
    this.look = look;
  }

  /**
   * Whether anything of this installation is held in the sandbox: a route that names a runtime it
   * fences, by itself or for while it is held, or the gates of a project that names no container,
   * unless the policy runs them open.
   * A policy that could not be read is taken for one that asks for the sandbox, as the defaults do.
   */
  private asked({ projects, policy, isolation }: Installed): boolean {
    if (policy === undefined || isolation === undefined) return true;
    // Every route, also each of those that a list of the policy holds, and with each the route that
    // it names to use while it is held: work goes there too.
    const named = Object.values(policy.routes).flat();
    const routes = named.flatMap((route) => [route, route?.whileHeld]);
    const routed = routes.some((route) => route !== undefined && this.fenced.includes(route.runtime));
    const gatesHeld = isolation.gates === "sandboxed" && !projects.every((project) => project.container);
    return routed || gatesHeld;
  }

  async examine(installed: Installed): Promise<Finding[]> {
    if (!this.asked(installed)) {
      const seen =
        "Nothing here is held in the sandbox: no route names a runtime that it fences, and the gates run open or in a container.";
      return [{ name: this.about, status: "absent", seen }];
    }
    const { errors, warnings } = await this.needs();
    if (errors.length > 0) {
      return [
        {
          name: this.about,
          status: "wrong",
          seen: `This system cannot run the sandbox. ${NEVER_UNFENCED}`,
          said: errors.join("; "),
          advice:
            "Install what is named as missing: on Linux that is bubblewrap, socat and ripgrep. On a machine that is isolated as a whole the gates may run open, with `gates: open` under `isolation` in the policy file. The runs of an agent need the sandbox all the same.",
        },
      ];
    }
    const { isolation } = installed;
    const look = isolation === undefined ? undefined : await this.look(isolation);
    return addWarningsOfSystem(findingsOfSandboxLook(look), warnings);
  }
}

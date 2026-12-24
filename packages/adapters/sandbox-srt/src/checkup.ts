import type { Examinable, Finding, Installed } from "@boros/application";

export type SandboxNeeds = { readonly errors: readonly string[]; readonly warnings: readonly string[] };

async function askSandboxRuntimeForSystemNeeds(): Promise<SandboxNeeds> {
  const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
  return SandboxManager.checkDependencies();
}

const WORK_WITHOUT_SANDBOX_NEVER_UNFENCED =
  "Without it a run is refused and a gate fails: neither goes on unfenced.";

export class SandboxCheckup implements Examinable {
  readonly about = "sandbox";
  private readonly fenced: readonly string[];
  private readonly needs: () => Promise<SandboxNeeds>;

  constructor(
    fenced: readonly string[],
    needs: () => Promise<SandboxNeeds> = askSandboxRuntimeForSystemNeeds,
  ) {
    this.fenced = fenced;
    this.needs = needs;
  }

  private isAnythingHeldInSandbox({ projects, policy, isolation }: Installed): boolean {
    if (policy === undefined || isolation === undefined) return true;
    const routesOfPolicy = Object.values(policy.routes).flat();
    const routesWithStandInsWhileHeld = routesOfPolicy.flatMap((route) => [route, route?.whileHeld]);
    const routed = routesWithStandInsWhileHeld.some(
      (route) => route !== undefined && this.fenced.includes(route.runtime),
    );
    const gatesHeld = isolation.gates === "sandboxed" && !projects.every((project) => project.container);
    return routed || gatesHeld;
  }

  async examine(installed: Installed): Promise<Finding[]> {
    if (!this.isAnythingHeldInSandbox(installed)) {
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
          seen: `This system cannot run the sandbox. ${WORK_WITHOUT_SANDBOX_NEVER_UNFENCED}`,
          said: errors.join("; "),
          advice:
            "Install what is named as missing: on Linux that is bubblewrap, socat and ripgrep. On a machine that is isolated as a whole the gates may run open, with `gates: open` under `isolation` in the policy file. The runs of an agent need the sandbox all the same.",
        },
      ];
    }
    const seen = `This system has what the sandbox needs. ${WORK_WITHOUT_SANDBOX_NEVER_UNFENCED}`;
    return [
      { name: this.about, status: "ok", seen, ...(warnings.length > 0 ? { said: warnings.join("; ") } : {}) },
    ];
  }
}

import type { Examinable, Finding, Installed } from "@boros/application";
import type { Policy } from "@boros/kernel";
import { RUNTIMES, type Runtimes } from "./runtimes.ts";

/** The routes of a policy, in the order their runtimes are looked at: who implements first, since every stream needs it. */
const ROUTES = ["implement", "plan", "review", "rescue", "propose"] as const;

/** The runtimes that the routes of a policy name, each once, with the routes that name it. */
function namedBy(policy: Policy): Map<string, string[]> {
  const named = new Map<string, string[]>();
  for (const route of ROUTES) {
    const runtime = policy.routes[route]?.runtime;
    if (runtime !== undefined) named.set(runtime, [...(named.get(runtime) ?? []), route]);
  }
  return named;
}

/** The runtimes whose runs are held in the sandbox, by name. */
export function sandboxedAmong(runtimes: Runtimes = RUNTIMES): string[] {
  return Object.keys(runtimes).filter((name) => runtimes[name]?.sandboxed === true);
}

/**
 * The runtime of each route of the policy: it exists by that name, and has what it needs outside
 * boros, which its own adapter looks at. The model of a route is not judged: no adapter can know a
 * name to be wrong without asking its vendor, and that spends.
 */
export class RuntimesCheckup implements Examinable {
  readonly about = "runtime";
  private readonly runtimes: Runtimes;

  constructor(runtimes: Runtimes = RUNTIMES) {
    this.runtimes = runtimes;
  }

  async examine(installed: Installed): Promise<Finding[]> {
    // A policy that could not be read names no route to look at, and is told as wrong where it was read.
    if (installed.policy === undefined) return [];
    const looks = [...namedBy(installed.policy)].map(([runtime, routes]) =>
      this.of(runtime, routes, installed),
    );
    return (await Promise.all(looks)).flat();
  }

  private async of(runtime: string, routes: readonly string[], installed: Installed): Promise<Finding[]> {
    const name = `${this.about} ${runtime}`;
    const parts = this.runtimes[runtime];
    if (parts === undefined) {
      const known = Object.keys(this.runtimes).join(", ");
      return [
        {
          name,
          status: "wrong",
          seen: `The policy names the runtime ${runtime} for ${routes.join(", ")}, and there is none by that name. The ones that exist are: ${known}.`,
          advice: `Name one that exists in \`routes.${routes[0]}.runtime\` of the policy file.`,
        },
      ];
    }
    if (parts.checkup === undefined) {
      const seen = `The runtime ${runtime} is part of boros, and needs no program and no sign-in outside it.`;
      return [{ name, status: "ok", seen }];
    }
    return (await parts.checkup()).examine(installed);
  }
}

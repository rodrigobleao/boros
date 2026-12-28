import type { Examinable, Finding, Installed } from "@boros/application";
import type { Policy } from "@boros/kernel";
import { RUNTIMES, type Runtimes } from "../installation/runtimes.ts";

/** One route of a policy: what it is called in a sentence, where it is written in the policy file, and its runtime. */
type Routed = { readonly called: string; readonly written: string; readonly runtime: string };

/** A route of the policy as it is written: its runtime, and the route it names to use while it is held. */
type Written = { readonly runtime: string; readonly whileHeld?: { readonly runtime: string } | undefined };

/**
 * A route, and after it the route that it names to use while it is held, when it names one: that
 * one is called after the route it stands in for, and is written under it in the policy file.
 */
function withOther(
  called: string,
  written: string,
  under: string,
  { runtime, whileHeld }: Written,
): Routed[] {
  const route = { called, written, runtime };
  if (whileHeld === undefined) return [route];
  const other = {
    called: `${called} while it is held`,
    written: `\`whileHeld.runtime\` under ${under}`,
    runtime: whileHeld.runtime,
  };
  return [route, other];
}

/**
 * Every route of a policy, in the order the policy holds them, which starts with who implements:
 * each route that is named by itself, and each of the routes that a list holds, counted from one
 * as a person counts them, each followed by the route it names to use while it is held. Nothing
 * here names a route, so one that the policy gains is walked too.
 */
function routesOf(policy: Policy): Routed[] {
  return Object.entries(policy.routes).flatMap(([name, held]): Routed[] => {
    if (held === undefined) return [];
    if ("runtime" in held) return withOther(name, `\`routes.${name}.runtime\``, `\`routes.${name}\``, held);
    return held.flatMap((each, index) => {
      const entry = `entry ${index + 1} of \`routes.${name}\``;
      return withOther(`${name} ${index + 1}`, `the runtime of ${entry}`, entry, each);
    });
  });
}

/** The runtimes that the routes of a policy name, each once, with the routes that name it. */
function namedBy(policy: Policy): Map<string, Routed[]> {
  const named = new Map<string, Routed[]>();
  for (const route of routesOf(policy))
    named.set(route.runtime, [...(named.get(route.runtime) ?? []), route]);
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

  private async of(runtime: string, routes: readonly Routed[], installed: Installed): Promise<Finding[]> {
    const name = `${this.about} ${runtime}`;
    const parts = this.runtimes[runtime];
    if (parts === undefined) {
      const known = Object.keys(this.runtimes).join(", ");
      return [
        {
          name,
          status: "wrong",
          seen: `The policy names the runtime ${runtime} for ${routes.map((route) => route.called).join(", ")}, and there is none by that name. The ones that exist are: ${known}.`,
          advice: `Name one that exists in ${routes[0]?.written} of the policy file.`,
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

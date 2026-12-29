import { InstantSchema, type Policy, RuntimeNameSchema } from "@boros/kernel";
import { z } from "zod";
import { saidBy, subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application } from "../ports.ts";

/** How much of one limit of a plan is used, in the time that the limit counts. */
export const QuotaWindowSchema = z.object({
  /** What the vendor calls the window, in words a person recognizes. */
  name: z.string(),
  /** How much of the window is used, from 0 to 100. Left out when the vendor does not say. */
  usedPercent: z.number().optional(),
  /** When the window starts again. Left out when the vendor does not say. */
  resetsAt: InstantSchema.optional(),
});
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

/** What reads how much of the plan of a runtime is used, without spending any of it. */
export interface Quotas {
  /**
   * The windows of the plan of a runtime: none for an account that has no limits by plan. Nothing
   * at all for a runtime whose quota boros has no way to read. It fails when the reading fails.
   */
  read(runtime: RuntimeName): Promise<readonly QuotaWindow[] | undefined>;
}

const runtime = RuntimeNameSchema;
type RuntimeName = z.infer<typeof runtime>;

/**
 * The quota of one runtime. `unreadable` is a runtime with no quota that boros can read, `read`
 * brings its windows, of which an account with no limits by plan has none, and `failed` is a
 * reading that did not work this time: why is said where the troubles of boros are said.
 */
export const RuntimeQuotaSchema = z.discriminatedUnion("kind", [
  z.object({ runtime, kind: z.literal("unreadable") }),
  z.object({ runtime, kind: z.literal("read"), windows: z.array(QuotaWindowSchema) }),
  z.object({ runtime, kind: z.literal("failed") }),
]);
export type RuntimeQuota = z.infer<typeof RuntimeQuotaSchema>;

/**
 * The runtimes that the policy gives work to, each named once: whoever implements first, and after
 * each route the one that it names to use while it is held.
 */
function runtimesOf({ routes }: Policy): RuntimeName[] {
  const named = [
    routes.implement,
    routes.plan,
    routes.review,
    routes.rescue,
    routes.interview,
    routes.propose,
  ];
  const taking = named.flatMap((route) => [route, route?.whileHeld]);
  return [...new Set(taking.flatMap((route) => (route ? [route.runtime] : [])))];
}

/** What the trouble of a quota that could not be read is about. */
const subjectOfQuota = (name: RuntimeName) => subjectThatMayWorkAgain(`the quota of ${name}`);

/**
 * The quota of every runtime that the policy gives work to. Reading it spends none of it. A
 * reading that fails is answered as failed and said as a trouble, and the others are still read.
 */
export async function quotasOf(
  app: Pick<Application, "policy" | "quotas" | "troubles">,
): Promise<RuntimeQuota[]> {
  const found: RuntimeQuota[] = [];
  for (const name of runtimesOf(app.policy)) {
    try {
      const windows = await app.quotas.read(name);
      found.push(
        windows
          ? { runtime: name, kind: "read", windows: [...windows] }
          : { runtime: name, kind: "unreadable" },
      );
      app.troubles.tell(subjectOfQuota(name), []);
    } catch (failure) {
      found.push({ runtime: name, kind: "failed" });
      app.troubles.tell(subjectOfQuota(name), [`The quota of ${name} could not be read. ${saidBy(failure)}`]);
    }
  }
  return found;
}

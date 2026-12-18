/**
 * The heart's modules (HEART-176): `heart.ts` imports this file before it builds the heart class, so every module
 * listed here has registered itself by then. A new module registers itself in its own file (`registerHeartModule`
 * and the `HeartMethods` declaration, see `registry.ts`) and adds one import line to the self-registered list below;
 * nothing else changes. The scheduler lets cards that add different modules write this file at once: the merge
 * resolves its one-line conflict like a changelog's (`scheduler/concurrency.ts`, BOROS_REGISTRY_PATHS).
 *
 * The modules that predate the registry are registered here, in the order the heart was first built from them.
 */
import { HeartActions } from "./actions";
import { HeartAutopilot } from "./autopilot";
import { HeartCardChanges } from "./card-changes";
import { HeartCardRefs } from "./card-refs";
import { HeartCards } from "./cards";
import { HeartCommands } from "./commands";
import { HeartDigest } from "./digest";
import { HeartHeadBatches } from "./head-batches";
import { HeartHeadOutput } from "./head-output";
import { HeartHeads } from "./heads";
import { HeartIncidents } from "./incidents";
import { HeartInterviews } from "./interviews";
import { HeartLifecycle } from "./lifecycle";
import { HeartMainHealth } from "./main-health";
import { HeartProblems } from "./problems";
import { HeartQuota } from "./quota";
import { registerHeartModule } from "./registry";
import { HeartReleases } from "./releases";
import { HeartScheduling } from "./scheduling";
import { HeartUpdateDrain } from "./update-drain";
import { HeartWaitingOnHuman } from "./waiting-on-human";

// Self-registered modules: one import line each, kept in alphabetical order.
import "./blocked-triage";
import "./criteria-reconcile";

declare module "./registry" {
  interface HeartMethods
    extends HeartLifecycle,
      HeartCards,
      HeartScheduling,
      HeartUpdateDrain,
      HeartCommands,
      HeartHeads,
      HeartInterviews,
      HeartHeadOutput,
      HeartHeadBatches,
      HeartActions,
      HeartCardChanges,
      HeartCardRefs,
      HeartDigest,
      HeartQuota,
      HeartProblems,
      HeartMainHealth,
      HeartReleases,
      HeartAutopilot,
      HeartWaitingOnHuman,
      HeartIncidents {}
}

for (const module of [
  HeartLifecycle,
  HeartCards,
  HeartScheduling,
  HeartUpdateDrain,
  HeartCommands,
  HeartHeads,
  HeartInterviews,
  HeartHeadOutput,
  HeartHeadBatches,
  HeartActions,
  HeartCardChanges,
  HeartCardRefs,
  HeartDigest,
  HeartQuota,
  HeartProblems,
  HeartMainHealth,
  HeartReleases,
  HeartAutopilot,
  HeartWaitingOnHuman,
  HeartIncidents,
])
  registerHeartModule(module);

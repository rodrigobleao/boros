/**
 * The heart's modules (HEART-176): `heart.ts` imports this file before it builds the heart class, so every module
 * listed here has registered itself by then. A new module registers itself in its own file (`registerHeartModule`
 * and the `HeartMethods` declaration, see `registry.ts`) and adds one import line to the self-registered list below;
 * nothing else changes. The scheduler lets cards that add different modules write this file at once: the merge
 * resolves its one-line conflict like a changelog's (`scheduler/concurrency.ts`, BOROS_REGISTRY_PATHS).
 *
 * The modules that predate the registry are registered here, in the order the heart was first built from them.
 */

import { BOROS_SLUG } from "@boros/shared";
import { OPERATOR_HANDLED, type WakeEvent } from "../operator";
import { incidentName } from "../operator/report";
import { OperatorShadow } from "../operator/shadow";
import { OPERATOR_VERIFY_CONSUMER, OperatorVerifier } from "../operator/verify";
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
import "./backlog-pull";
import "./blocked-triage";
import "./criteria-reconcile";
import "./finished-card-sessions";
import "./head-resume";
import "./operator-loop";
import "./power-watch";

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

/**
 * The operator's shadow record and verification (boros#1454, #1479): a heart module with no methods, only its wiring.
 * Its consumer of `incident.changed` (ADR 0072) scores a resolved incident's proposal, gives a failed mitigation one
 * more operator turn and then asks the user once. The shadow record is per heart (`operatorShadow`), shared with
 * nothing else here.
 */
export class HeartOperatorVerify {
  /** The operator's shadow record, built with the heart. */
  operatorShadow!: OperatorShadow;
  /** The operator's verification of its mitigations. */
  operatorVerifier!: OperatorVerifier;
}

declare module "./registry" {
  interface HeartMethods extends HeartOperatorVerify {}
}

registerHeartModule(HeartOperatorVerify, {
  init: (heart) => {
    const db = heart.d.db;
    const kv = {
      get: (key: string) => db.kvGet(key),
      set: (key: string, value: string) => db.kvSet(key, value),
    };
    const warn = (line: string) => heart.d.log?.warn(line);
    heart.operatorShadow = new OperatorShadow({ kv, now: heart.now, warn });
    heart.operatorVerifier = new OperatorVerifier({
      kv,
      now: heart.now,
      incidents: heart.incidents,
      shadow: heart.operatorShadow,
      // The head commands audited in the undo log for the project (boros as a whole is the boros project) in the window.
      ran: (project, from, to) =>
        db
          .all<{ action: string }>(
            "SELECT action FROM undo_log WHERE project = ? AND at >= ? AND at <= ? ORDER BY seq",
            project === "" ? BOROS_SLUG : project,
            from,
            to,
          )
          .map((row) => row.action),
      // The operator's extra run: the incident wakes it again, as its opening did.
      again: (incident, why) => {
        warn(`operator: ${incidentName(incident)} gets one more run: ${why}`);
        db.run("DELETE FROM kv WHERE key = ?", `${OPERATOR_HANDLED}${incident.id}`);
        const event: WakeEvent = {
          at: heart.now().toISOString(),
          data: { incident: incident.id, from: null, to: incident.state },
        };
        heart.operator.wake(event);
      },
      ask: (incident, question) => {
        const project = incident.project === "" ? BOROS_SLUG : incident.project;
        heart.notify(
          "head.question",
          `Incident needs you: ${incidentName(incident)}`,
          question,
          `/p/${project}`,
        );
        heart.noteForHead(project, question);
      },
      warn,
    });
    heart.operatorVerifier.init();
    heart.eventConsumers.register(OPERATOR_VERIFY_CONSUMER, (event) =>
      event.kind === "incident.changed" ? heart.operatorVerifier.follow(event) : undefined,
    );
  },
});

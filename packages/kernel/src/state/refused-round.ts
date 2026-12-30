import { z } from "zod";
import { type CommitId, GateNameSchema, type GatePurpose } from "../plan/plan.ts";
import type { StateIn } from "./evolution.ts";
import type { PartOfRound, PassThatSettlesRefusal } from "./movement.ts";
import type { Progress } from "./progress.ts";

export const OutsideCauseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("gate"), gate: GateNameSchema, judgedBy: z.enum(["gates", "checks"]) }),
  z.object({ kind: z.literal("no_gate") }),
]);
export type OutsideCause = z.infer<typeof OutsideCauseSchema>;

type WhatRoundJudged =
  | { readonly purpose: Extract<GatePurpose, "step">; readonly refusedBy: PartOfRound }
  | {
      readonly purpose: Extract<GatePurpose, "integration">;
      readonly head: CommitId;
      readonly refusedBy: PartOfRound;
    }
  | {
      readonly purpose: Extract<GatePurpose, "change">;
      readonly head: CommitId;
      readonly refusedBy: "checks";
    }
  | { readonly purpose: Extract<GatePurpose, "entry">; readonly head: CommitId; readonly refusedBy: "entry" };

type WhatStreamHadThen = Pick<
  Progress,
  "attempt" | "rescued" | "contender" | "diagnosis" | "replans" | "passedTimeLimit" | "reviewRound" | "letIn"
>;

export type RefusedRound = WhatRoundJudged & { readonly gate: string } & WhatStreamHadThen;

export type JudgedByGates = StateIn<"verifying" | "checking" | "reverifying" | "proving">;

function readWhatRoundJudged(judged: JudgedByGates): WhatRoundJudged {
  switch (judged.status) {
    case "verifying":
      return { purpose: "step", refusedBy: judged.awaits };
    case "checking":
      return { purpose: "change", head: judged.head, refusedBy: "checks" };
    case "reverifying":
      return { purpose: "integration", head: judged.head, refusedBy: judged.awaits };
    case "proving":
      return { purpose: "entry", head: judged.head, refusedBy: "entry" };
  }
}

export function findPassThatSettlesRefusal(judged: JudgedByGates): PassThatSettlesRefusal {
  return readWhatRoundJudged(judged).refusedBy;
}

export function copyWhatStreamHadThen(had: WhatStreamHadThen): WhatStreamHadThen {
  const { attempt, rescued, contender, diagnosis, replans, passedTimeLimit, reviewRound, letIn } = had;
  return { attempt, rescued, contender, diagnosis, replans, passedTimeLimit, reviewRound, letIn };
}

export function recordRefusedRound(judged: JudgedByGates, gate: string): RefusedRound {
  return { ...readWhatRoundJudged(judged), gate, ...copyWhatStreamHadThen(judged) };
}

export function nameOutsideCause(gate: string, refusedBy: PassThatSettlesRefusal): OutsideCause {
  return { kind: "gate", gate, judgedBy: refusedBy === "checks" ? "checks" : "gates" };
}

export function readOutsideCause({ refusedRound }: Pick<Progress, "refusedRound">): OutsideCause {
  if (refusedRound === undefined) return { kind: "no_gate" };
  return nameOutsideCause(refusedRound.gate, refusedRound.refusedBy);
}

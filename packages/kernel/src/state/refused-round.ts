import { z } from "zod";
import { type CommitId, GateNameSchema, type GatePurpose } from "../plan/plan.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import type { StateIn } from "./evolution.ts";
import type { PartOfRound, PassThatSettlesRefusal } from "./movement.ts";
import type { Progress } from "./progress.ts";
import type { UnheldRound } from "./state.ts";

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
      readonly unheldBeside?: UnheldRound;
    }
  | {
      readonly purpose: Extract<GatePurpose, "change">;
      readonly head: CommitId;
      readonly oncePassed: StateIn<"checking">["oncePassed"];
      readonly refusedBy: "checks";
    }
  | {
      readonly purpose: Extract<GatePurpose, "entry">;
      readonly head: CommitId;
      readonly refusedBy: "entry";
      readonly unheldBeside?: UnheldRound;
    };

type WhatStreamHadThen = Pick<
  Progress,
  | "attempt"
  | "rescued"
  | "contender"
  | "diagnosis"
  | "replans"
  | "passedTimeLimit"
  | "reviewRound"
  | "letIn"
  | "openMend"
>;

export type RefusedRound = WhatRoundJudged & { readonly gate: string } & WhatStreamHadThen;

export type JudgedByGates = StateIn<"verifying" | "checking" | "reverifying" | "proving">;

function readWhatRoundJudged(judged: JudgedByGates): WhatRoundJudged {
  switch (judged.status) {
    case "verifying":
      return { purpose: "step", refusedBy: judged.awaits };
    case "checking":
      return { purpose: "change", head: judged.head, oncePassed: judged.oncePassed, refusedBy: "checks" };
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
  const { attempt, rescued, contender, diagnosis, replans, passedTimeLimit, reviewRound, letIn, openMend } =
    had;
  return { attempt, rescued, contender, diagnosis, replans, passedTimeLimit, reviewRound, letIn, openMend };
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

export const WhyTriedNowSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("wait_over") }),
  z.object({ kind: z.literal("gone_on_trunk") }),
  z.object({ kind: z.literal("gone_on_stream"), stream: StreamIdSchema }),
]);
export type WhyTriedNow = z.infer<typeof WhyTriedNowSchema>;

export const OutsideTrySchema = z.object({
  number: z.number().int().positive(),
  because: WhyTriedNowSchema,
  asksAgain: z.enum(["gates", "run"]),
});
export type OutsideTry = z.infer<typeof OutsideTrySchema>;

type GateInPart = { readonly gate: string; readonly refusedBy: PassThatSettlesRefusal };

export type StandingCause = GateInPart & { readonly why: string };

export type OutsideTries = { readonly made: number; readonly standing: readonly StandingCause[] };

export const NO_OUTSIDE_TRIES: OutsideTries = { made: 0, standing: [] };

export function countOutsideTriesAnew({ standing }: OutsideTries): OutsideTries {
  return { made: 0, standing };
}

function isSameGateInPart(one: GateInPart, other: GateInPart): boolean {
  return one.gate === other.gate && one.refusedBy === other.refusedBy;
}

export function findStandingCause(
  { standing }: OutsideTries,
  refusal: GateInPart,
): StandingCause | undefined {
  return standing.find((cause) => isSameGateInPart(cause, refusal));
}

export function rememberStandingCause(
  standing: readonly StandingCause[],
  cause: StandingCause,
): readonly StandingCause[] {
  return [...standing.filter((earlier) => !isSameGateInPart(earlier, cause)), cause];
}

export function outsideTriesAfterPass(
  { made, standing }: OutsideTries,
  passed: PassThatSettlesRefusal,
): OutsideTries {
  return { made, standing: standing.filter(({ refusedBy }) => refusedBy !== passed) };
}

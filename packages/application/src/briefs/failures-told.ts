import type { Diagnosis, GateFailure, StreamEvent } from "@boros/kernel";
import { countWithNoun } from "../shared/text.ts";

type BodyOf<Type extends StreamEvent["type"]> = Extract<StreamEvent, { readonly type: Type }>;
type WayOfMend = BodyOf<"MendWent">["way"];
export type WhyMendWentWhole = Extract<WayOfMend, { readonly kind: "whole" }>["why"];

export const WORK_OF_LAST_ATTEMPT_IS_HERE =
  "The work of the last attempt is in this folder, not committed: `git status` and `git diff` show it.";

export const REVIEW_OF_JOINED_PLACES =
  "A review of the joined places alone, asked once the gates of this machine passed the joined work";

export function describeRefusal({ gate, detail }: GateFailure): string {
  return `The check ${gate} refused the work. The end of what it printed:\n${detail}`;
}

export function listPartsOfDiagnosis({ cause, evidence, advice }: Diagnosis): string {
  return [`The cause: ${cause}`, `What shows it: ${evidence}`, `The advice: ${advice}`].join("\n");
}

export function describeWhyMendWentWhole(why: WhyMendWentWhole): string {
  switch (why.kind) {
    case "turned_off":
      return "the policy turns the short way off";
    case "too_many_lines":
      return `no test noticed a wrong change at ${countWithNoun(why.count, "line")}, and the policy allows ${why.limit}`;
    case "round_owed":
      return "it was refused in the round that an earlier short mend left owed";
    case "not_alone":
      return "another check did not pass either";
    case "unreadable":
      return "the lines could not be read from the refusal";
    case "not_only_tests":
      return "it touched a file that is no test";
    case "loosens_test":
      return "it took away or loosened a test that was there";
    case "still_unnoticed":
      return "a wrong change is still unnoticed";
    case "could_not_be_tried":
      return "it could not be tried on this machine";
  }
}

export function describeWayOfMend({ way }: BodyOf<"MendWent">): string {
  return way.kind === "short"
    ? "Tests alone mended what the checks had refused, and every wrong change was noticed then."
    : `The refusal of the whole change is mended with every check again: ${describeWhyMendWentWhole(way.why)}.`;
}

export function titleRoundOfJoining({ files }: BodyOf<"ClashJoined">): string {
  return `The committed change clashed with the trunk in ${countWithNoun(files.count, "file")}, where no line was changed by both, so a program joined the two, and the commits of the change have other names since`;
}

export function describeUndoneJoining({ refusal }: BodyOf<"JoiningUndone">): string {
  const undone = "The joining was undone, and the change is what it was before it";
  switch (refusal.kind) {
    case "gate":
      return `${undone}. ${describeRefusal(refusal)}`;
    case "review":
      return `${undone}, since its review found ${countWithNoun(refusal.findings.length, "problem")}.`;
    case "no_verdict":
      return `${undone}, since no review of it gave a verdict: ${refusal.why}`;
    case "clashed_again":
      return `${undone}, since the trunk moved before it was judged and clashed with the joined work.`;
  }
}

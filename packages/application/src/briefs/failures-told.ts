import type { Diagnosis, GateFailure, StreamEvent } from "@boros/kernel";
import { countWithNoun } from "../shared/text.ts";

type WayOfMend = Extract<StreamEvent, { readonly type: "MendWent" }>["way"];
export type WhyMendWentWhole = Extract<WayOfMend, { readonly kind: "whole" }>["why"];

export const WORK_OF_LAST_ATTEMPT_IS_HERE =
  "The work of the last attempt is in this folder, not committed: `git status` and `git diff` show it.";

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

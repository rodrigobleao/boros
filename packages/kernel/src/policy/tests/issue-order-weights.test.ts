import { describe, expect, it } from "vitest";
import { IssueOrderWeightsSchema } from "../issue-order-weights.ts";

const accepts = (told: object) => expect(IssueOrderWeightsSchema.safeParse(told).success).toBe(true);
const refuses = (told: object) => expect(IssueOrderWeightsSchema.safeParse(told).success).toBe(false);

describe("the weights of the order of the issues", () => {
  it.each(["securityFlaw", "defectNeverSeen", "improvement", "cleanUp"])(
    "take from 0 to 100 points for work: %s",
    (kind) => {
      for (const points of [0, 0.5, 8, 100]) accepts({ work: { defectSeen: 100, [kind]: points } });
      for (const points of [-0.1, 100.1]) refuses({ work: { defectSeen: 100, [kind]: points } });
    },
  );

  it.each(["streamsHarmed", "issuesLetGoOn", "weeksOpen"])(
    "take what each counts, and the most: %s",
    (counted) => {
      for (const field of ["ofEach", "most"]) {
        for (const points of [0, 100]) accepts({ [counted]: { [field]: points } });
        for (const points of [-0.1, 100.1]) refuses({ [counted]: { [field]: points } });
      }
    },
  );

  it.each(["small", "medium", "large"])("divide by 1 at least and 10 at most: %s", (size) => {
    for (const divisor of [1, 10]) accepts({ dividedBy: { [size]: divisor } });
    for (const divisor of [0.9, 10.1]) refuses({ dividedBy: { [size]: divisor } });
  });

  it("read from 1 to 500 whole changes, and a share from nothing to all of them", () => {
    for (const lastChanges of [1, 500]) accepts({ filesInCommon: { lastChanges } });
    for (const lastChanges of [0, 501, 1.5]) refuses({ filesInCommon: { lastChanges } });
    for (const leftOutAboveShare of [0, 1]) accepts({ filesInCommon: { leftOutAboveShare } });
    for (const leftOutAboveShare of [-0.1, 1.1]) refuses({ filesInCommon: { leftOutAboveShare } });
  });

  it("give a defect that was seen no fewer points than one that never was, and say so", () => {
    accepts({ work: { defectSeen: 4, defectNeverSeen: 4 } });
    const refused = IssueOrderWeightsSchema.safeParse({ work: { defectSeen: 3 } });
    expect(refused.error?.issues).toMatchObject([
      {
        path: ["work", "defectSeen"],
        message: "A defect that was seen cannot have fewer points than one that never was.",
      },
    ]);
  });

  it("refuse a key that they do not know, at every level", () => {
    for (const told of [
      { other: 1 },
      { work: { other: 1 } },
      { weeksOpen: { other: 1 } },
      { dividedBy: { other: 1 } },
      { filesInCommon: { other: 1 } },
    ]) {
      refuses(told);
    }
  });
});

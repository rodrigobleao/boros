import { describe, expect, it } from "vitest";
import { PART_OF_BOROS_JSON_SCHEMA } from "../../agent/part-of-boros-answer.ts";
import { MAX_ENDING_CHARS } from "../../agent/run-contract.ts";
import { RUN_VERDICT_JSON_SCHEMA, RunVerdictSchema } from "../run-answer.ts";

const isRead = (summary: string) => RunVerdictSchema.safeParse({ status: "done", summary }).success;

describe("what a run of a step answers", () => {
  it("is asked as a status and a summary, and may name a part of boros, with nothing else beside them", () => {
    expect(RUN_VERDICT_JSON_SCHEMA).toEqual({
      type: "object",
      properties: {
        status: { type: "string", enum: expect.any(Array), description: expect.any(String) },
        summary: { type: "string", description: expect.any(String) },
        partOfBoros: { ...PART_OF_BOROS_JSON_SCHEMA, description: expect.any(String) },
      },
      required: ["status", "summary"],
      additionalProperties: false,
    });
  });

  it("is told that a part of boros goes with done too, since no one else can say it", () => {
    expect(RUN_VERDICT_JSON_SCHEMA.properties.partOfBoros.description).toBe(
      "Only when what is wrong is in boros itself, the program that gives this work to agents and judges it, and not in the work: the part of boros that would have to change. Fill it only when something you read or ran shows the fault, as when a review asks for what a rule refuses. Leave it out for a fault of the work, of the request or of the project's own code, and when in doubt. It goes with the status blocked and also with done: a run that did what it could about a finding that a rule of the repository refuses is done, and is the only one that can say so. With any other status it is not kept",
    );
  });

  it("has a summary, as long as an ending may be and no longer", () => {
    expect(
      [0, 1, MAX_ENDING_CHARS, MAX_ENDING_CHARS + 1].map((length) => isRead("x".repeat(length))),
    ).toEqual([false, true, true, false]);
  });
});

import { describe, expect, it } from "vitest";
import {
  ANALYST_JSON_SCHEMA,
  ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED,
  isGoOnOffered,
} from "../analyst-answer.ts";
import {
  isStopOffered,
  LADDER_END_JSON_SCHEMA,
  LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON,
  LadderEndAnswerSchema,
} from "../ladder-end-answer.ts";

const REPLAN_OR_STOP =
  "replan: the step that the work is at and every step after it get a new plan, which is refused when every step is done. stop: the work stops here for a person, and what was done is kept";
const WHY =
  "With replan, why the rest needs a new plan, in one sentence: it is what the planner will read. With stop, the reason the work stops, in one sentence: it is what a person will read. At most 500 characters";

describe("what an analyst may answer at the end of the ladder", () => {
  it("is to go on, to have the rest planned again or to stop, each with why and none with a forecast", () => {
    expect(LADDER_END_JSON_SCHEMA).toEqual({
      type: "object",
      properties: {
        answer: {
          type: "string",
          enum: ["go_on", "replan", "stop"],
          description: `go_on: the step gets its attempts anew, and the work goes on as it is planned. ${REPLAN_OR_STOP}`,
        },
        why: {
          type: "string",
          description: `With go_on, why more tries can pass where these did not, in a sentence or two. ${WHY}`,
        },
      },
      required: ["answer", "why"],
      additionalProperties: false,
    });
  });

  it("is only to have the rest planned again or to stop when a go on would not be taken", () => {
    expect(LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON).toEqual({
      type: "object",
      properties: {
        answer: { type: "string", enum: ["replan", "stop"], description: REPLAN_OR_STOP },
        why: { type: "string", description: WHY },
      },
      required: ["answer", "why"],
      additionalProperties: false,
    });
  });

  it("tells its question from the one past the forecast, which offers no stop, and says whether going on is offered", () => {
    const ofLadderEnd = [LADDER_END_JSON_SCHEMA, LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON];
    expect(ofLadderEnd.map(isStopOffered)).toEqual([true, true]);
    expect(ofLadderEnd.map(isGoOnOffered)).toEqual([true, false]);
    const others = [ANALYST_JSON_SCHEMA, ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED, {}];
    expect(others.filter(isStopOffered)).toEqual([]);
  });

  it.each(["go_on", "replan", "stop"])(
    "is read as `%s` with its reason alone, and refused when the reason is missing or says nothing",
    (answer) => {
      const said = { answer, why: "Each round was refused on other lines." };
      expect(LadderEndAnswerSchema.parse(said)).toEqual(said);
      expect(LadderEndAnswerSchema.parse({ ...said, why: ` ${said.why}\n`, forecastUsd: 9 })).toEqual(said);
      const wrong = [{ answer }, { ...said, why: "" }, { ...said, why: " \n" }, { ...said, why: 7 }];
      expect(wrong.filter((each) => LadderEndAnswerSchema.safeParse(each).success)).toEqual([]);
    },
  );

  it("is not one of the answers to the other question, nor none at all", () => {
    const why = "The shop keeps no price.";
    const wrong = [{ answer: "end", why }, { answer: "go_on_anew", why }, { why }, undefined];
    expect(wrong.filter((each) => LadderEndAnswerSchema.safeParse(each).success)).toEqual([]);
  });
});

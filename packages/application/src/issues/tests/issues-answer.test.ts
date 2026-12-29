import { describe, expect, it } from "vitest";
import { ISSUES_JSON_SCHEMA } from "../issues-answer.ts";
import golden from "./issues-answer.golden.json" with { type: "json" };

describe("the answer that a reader of issues is asked for", () => {
  it("is the one in issues-answer.golden.json", () => {
    expect(JSON.parse(JSON.stringify(ISSUES_JSON_SCHEMA))).toStrictEqual(golden);
  });
});

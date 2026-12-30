import { afterEach, describe, expect, it, vi } from "vitest";
import { marksAmongVariables, marksHandedDownByJob, ownMarkOfJob } from "../job-marks.ts";

afterEach(() => vi.unstubAllEnvs());

describe("the marks that a job hands down", () => {
  it("are its own alone when nothing marks the process that starts it", () => {
    vi.stubEnv("BOROS_JOB_MARKS", undefined);
    expect(marksHandedDownByJob("5f0c-inner")).toBe("5f0c-inner");
  });

  it("are those of the process that starts it too, before its own", () => {
    vi.stubEnv("BOROS_JOB_MARKS", "11aa-outer,22bb-middle");
    expect(marksHandedDownByJob("5f0c-inner")).toBe("11aa-outer,22bb-middle,5f0c-inner");
  });
});

describe("the mark of a job itself", () => {
  it("is the last of those handed down to it, and nothing in a process that is no job", () => {
    vi.stubEnv("BOROS_JOB_MARKS", "11aa-outer,5f0c-inner");
    expect(ownMarkOfJob()).toBe("5f0c-inner");
    vi.stubEnv("BOROS_JOB_MARKS", undefined);
    expect(ownMarkOfJob()).toBeUndefined();
  });
});

describe("the marks among the variables of a process", () => {
  it.each([
    { variables: [], marks: [] },
    { variables: ["PATH=/usr/bin", "HOME=/home/ana"], marks: [] },
    { variables: ["PATH=/usr/bin", "BOROS_JOB_MARKS=5f0c-inner", "HOME=/home/ana"], marks: ["5f0c-inner"] },
    { variables: ["BOROS_JOB_MARKS=11aa-outer,5f0c-inner"], marks: ["11aa-outer", "5f0c-inner"] },
    { variables: ["MY_BOROS_JOB_MARKS=5f0c-inner", "BOROS_JOB_MARKS_OLD=5f0c-inner"], marks: [] },
    { variables: ["NOTE=BOROS_JOB_MARKS=5f0c-inner"], marks: [] },
  ])("are $marks in $variables", ({ variables, marks }) => {
    expect(marksAmongVariables(variables)).toEqual(marks);
  });
});

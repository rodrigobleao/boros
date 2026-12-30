import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyOfBodies, passed, planned, rejected } from "../../testing/stored.ts";
import { reportOf, WorkReportSchema } from "../report.ts";

const whole = { changeRead: { kind: "whole" } };
const sinceApproval = { changeRead: { kind: "since_approval", approved: "a".repeat(40) } };
const refusal = rejected("src/a.ts");
const noVerdict = { type: "ReviewFailed", round: 1, usage: NO_USAGE, why: "It gave no verdict." };
const putOff = {
  type: "ReviewPostponed",
  round: 1,
  usage: NO_USAGE,
  runtime: "fake",
  until: 9_000,
  why: "No quota.",
};

const streamOfBodies = (name: string, ...bodies: readonly unknown[]) =>
  historyOfBodies(
    name,
    [planned(), ...bodies].map((body, index) => [1_000 * (index + 1), body] as const),
  );

const NONE = { reviews: 0, approved: 0, rejected: 0, noVerdict: 0 };

describe("the reviews of each reading, in the report", () => {
  it("counts every review of every stream under its reading, by how it ended", () => {
    const report = reportOf([
      streamOfBodies(
        "books",
        { ...refusal, ...whole },
        { ...refusal, ...whole },
        { ...noVerdict, ...whole },
        { ...passed, ...whole },
        { ...refusal, ...sinceApproval },
        { ...passed, ...sinceApproval },
      ),
      streamOfBodies(
        "maps",
        { ...passed, ...whole },
        putOff,
        { ...noVerdict, ...sinceApproval },
        { ...noVerdict, ...sinceApproval },
        { ...passed, ...sinceApproval },
        { ...passed, ...sinceApproval },
      ),
    ]);
    expect(report.reviewsByChangeRead).toEqual({
      whole: { reviews: 5, approved: 2, rejected: 2, noVerdict: 1 },
      sinceApproval: { reviews: 6, approved: 3, rejected: 1, noVerdict: 2 },
      notRecorded: 0,
    });
    expect(report).toMatchObject({ reviewed: 2, approvedAtFirstReading: 1 });
    expect(WorkReportSchema.parse(report)).toEqual(report);
  });

  it("counts the reviews of an older log apart, as neither reading, and changes no other number of them", () => {
    const report = reportOf([streamOfBodies("books", refusal, noVerdict, putOff, passed)]);
    expect(report.reviewsByChangeRead).toEqual({ whole: NONE, sinceApproval: NONE, notRecorded: 3 });
    expect(report).toMatchObject({ reviewed: 1, approvedAtFirstReading: 0 });
  });

  it("counts each kind of event where it belongs in a log that holds both", () => {
    const report = reportOf([
      streamOfBodies("books", refusal, passed, { ...refusal, ...sinceApproval }, { ...passed, ...whole }),
    ]);
    expect(report.reviewsByChangeRead).toEqual({
      whole: { ...NONE, reviews: 1, approved: 1 },
      sinceApproval: { ...NONE, reviews: 1, rejected: 1 },
      notRecorded: 2,
    });
  });

  it("leaves out the streams that began before the period", () => {
    const histories = [streamOfBodies("books", { ...passed, ...whole })];
    expect(reportOf(histories, InstantSchema.parse(1_000)).reviewsByChangeRead.whole.reviews).toBe(1);
    expect(reportOf(histories, InstantSchema.parse(1_001)).reviewsByChangeRead.whole.reviews).toBe(0);
  });

  it("takes nothing but whole counts from zero up", () => {
    const report = reportOf([]);
    const isRead = (notRecorded: number) =>
      WorkReportSchema.safeParse({
        ...report,
        reviewsByChangeRead: { ...report.reviewsByChangeRead, notRecorded },
      }).success;
    expect([0, 1, -1, 0.5].map(isRead)).toEqual([true, true, false, false]);
  });
});

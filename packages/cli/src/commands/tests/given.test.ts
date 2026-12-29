import { describe, expect, it } from "vitest";
import { commitGiven, issueNumberGiven, streamGiven } from "../given.ts";

describe("the stream that a command names", () => {
  it("is read when it is a stream id", () => {
    expect(streamGiven("books")).toEqual({ kind: "read", value: "books" });
  });

  it("is missing when it is left out", () => {
    expect(streamGiven(undefined)).toEqual({ kind: "missing" });
  });

  it("is refused, saying what a stream id is made of, when it is not one", () => {
    expect(streamGiven("not a stream")).toEqual({
      kind: "refused",
      why: '"not a stream" is not a stream id: a stream id is made of letters, digits, "-" and "_", begins with a letter or a digit, and has at most 64 characters',
    });
  });
});

describe("the issue that a command names", () => {
  it("is read by its number, also as it is written in a text", () => {
    expect(issueNumberGiven("12")).toEqual({ kind: "read", value: 12 });
    expect(issueNumberGiven("#7")).toEqual({ kind: "read", value: 7 });
    expect(issueNumberGiven("123456789")).toEqual({ kind: "read", value: 123_456_789 });
  });

  it("is missing when it is left out", () => {
    expect(issueNumberGiven(undefined)).toEqual({ kind: "missing" });
  });

  it.each(["", "0", "-1", "1.5", "012", "books", "12 books", "##1", "1234567890"])(
    "is refused, saying what is taken, when it is %j",
    (written) => {
      expect(issueNumberGiven(written)).toEqual({
        kind: "refused",
        why: `${JSON.stringify(written)} is not the number of an issue: issues takes a whole number, as in boros issues 12`,
      });
    },
  );
});

describe("the commit that --commit names", () => {
  it("is read by its whole id or a beginning of it of seven characters or more", () => {
    const whole = "0123456789abcdef0123456789abcdef01234567";
    expect(commitGiven(whole)).toEqual({ kind: "read", value: whole });
    expect(commitGiven("0123456")).toEqual({ kind: "read", value: "0123456" });
  });

  it("is refused, saying what --commit takes, when it is too short or not written in hex", () => {
    const refused = {
      kind: "refused",
      why: "--commit takes the id of the commit, or a beginning of it of at least 7 characters of 0-9 and a-f",
    };
    for (const written of ["012345", "ABCDEF0", "g123456", ""]) {
      expect(commitGiven(written), written).toEqual(refused);
    }
  });
});

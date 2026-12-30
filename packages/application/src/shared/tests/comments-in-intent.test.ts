import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { joinTitleTextAndComments, leaveOutComments } from "../comments-in-intent.ts";

const HEADING =
  "The comments on this request, by people who may ask for work, the oldest first. Where one corrects what stands above it, the comment holds:";
const commentAt = (writtenAt: number, text: string, by = "ana") => ({
  by,
  writtenAt: InstantSchema.parse(writtenAt),
  text,
});

describe("the title, the text and the comments of a request, as one text", () => {
  it("are the title, a blank line and the text when nobody wrote a comment", () => {
    const body = "A model for a book.\nA page that lists them.";
    expect(joinTitleTextAndComments({ title: "Sell books", body, comments: [] })).toBe(
      "Sell books\n\nA model for a book.\nA page that lists them.",
    );
  });

  it.each(["", " \r\n "])("are the title alone when the text is blank: %j", (body) => {
    expect(joinTitleTextAndComments({ title: "Sell books", body, comments: [] })).toBe("Sell books");
  });

  it("have each comment under who wrote it and when, in the order given", () => {
    const comments = [commentAt(0, "Only new ones."), commentAt(60_000, "Old ones too.", "bob")];
    expect(joinTitleTextAndComments({ title: "Sell books", body: "", comments })).toBe(
      [
        "Sell books",
        HEADING,
        "ana wrote at 1970-01-01T00:00:00.000Z:\nOnly new ones.",
        "bob wrote at 1970-01-01T00:01:00.000Z:\nOld ones too.",
      ].join("\n\n"),
    );
  });

  it("have no space around them, end their lines one way, and leave out a comment that shows nothing", () => {
    const comments = [commentAt(0, " \r\n"), commentAt(0, "\r\n One.\r\nTwo. ")];
    const body = "\r\n A model.\r\nA page.\r\n";
    expect(joinTitleTextAndComments({ title: "  Sell books ", body, comments })).toBe(
      `Sell books\n\nA model.\nA page.\n\n${HEADING}\n\nana wrote at 1970-01-01T00:00:00.000Z:\nOne.\nTwo.`,
    );
    expect(joinTitleTextAndComments({ title: "Sell books", body: "", comments: comments.slice(0, 1) })).toBe(
      "Sell books",
    );
  });

  it("give back the title and the text without the comments, and any other text as it is", () => {
    const words = { title: "Sell books", body: "A model.\n\nA page." };
    const told = joinTitleTextAndComments({ ...words, comments: [commentAt(0, "Only new ones.")] });
    expect(leaveOutComments(told)).toBe("Sell books\n\nA model.\n\nA page.");
    expect(leaveOutComments("Sell books\n\nA model.")).toBe("Sell books\n\nA model.");
    expect(leaveOutComments(`${HEADING}\n\nSell books`)).toBe(`${HEADING}\n\nSell books`);
  });
});

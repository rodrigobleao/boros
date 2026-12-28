import { describe, expect, it } from "vitest";
import { MAX_REVIEW_NOTE_CHARS, MAX_REVIEW_NOTES, ProjectConfigSchema } from "../project.ts";

const shop = { id: "shop", organization: "acme", repository: "/data/shop.git" };

function withReviewNotes(reviewNotes: unknown) {
  return ProjectConfigSchema.safeParse({ ...shop, reviewNotes });
}

describe("the sentences that a project asks of its reviewer", () => {
  it("are none unless the project names them", () => {
    expect(ProjectConfigSchema.parse(shop).reviewNotes).toBeUndefined();
  });

  it("are a few: a longer list is refused", () => {
    const notes = Array.from({ length: MAX_REVIEW_NOTES + 1 }, (_, index) => `Read rule ${index}.`);
    const fewest = notes.slice(0, MAX_REVIEW_NOTES);
    expect(withReviewNotes(fewest).data?.reviewNotes).toEqual(fewest);
    expect(withReviewNotes(notes).success).toBe(false);
  });

  it("are each a sentence: a longer text is refused", () => {
    const longest = "a".repeat(MAX_REVIEW_NOTE_CHARS);
    expect(withReviewNotes([longest]).data?.reviewNotes).toEqual([longest]);
    expect(withReviewNotes([`${longest}a`]).success).toBe(false);
  });

  it("are refused when one is empty", () => {
    expect(withReviewNotes(["Name the test that holds each limit.", ""]).success).toBe(false);
  });
});

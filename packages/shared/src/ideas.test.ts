import { describe, expect, it } from "vitest";
import { CreateIdeaRequest, ideaTitle } from "./ideas";

describe("ideas", () => {
  it("accepts a client id with text and trims the text", () => {
    expect(CreateIdeaRequest.parse({ id: "abcd1234", text: "  dark mode  " }).text).toBe("dark mode");
  });
  it("rejects whitespace-only text", () => {
    expect(CreateIdeaRequest.safeParse({ id: "abcd1234", text: " \n " }).success).toBe(false);
  });
  it("rejects an invalid id", () => {
    expect(CreateIdeaRequest.safeParse({ id: "../x", text: "a" }).success).toBe(false);
  });
  it("titles an idea by its first non-empty line", () => {
    expect(ideaTitle("\n  first line \nsecond")).toBe("first line");
  });
});

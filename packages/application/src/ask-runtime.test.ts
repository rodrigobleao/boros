import { describe, expect, it } from "vitest";
import { z } from "zod";
import { refusalOf } from "./ask-runtime.ts";
import { zodSays } from "./testing/zod-says.ts";

const OPENING = "The agent ended without the report that was asked.";

const errorOf = (schema: z.ZodType, answer: unknown): z.ZodError => {
  const read = schema.safeParse(answer);
  if (read.success) throw new Error("The answer fits the schema.");
  return read.error;
};

const fourFields = z.object({ a: z.string(), b: z.string(), c: z.string(), d: z.string() });

describe("the reason an answer that failed its schema was refused", () => {
  it("names the field that was wrong, and how", () => {
    const schema = z.object({ status: z.string(), summary: z.string() });
    const answer = { status: "done" };

    expect(refusalOf(OPENING, errorOf(schema, answer))).toBe(
      `${OPENING} What was wrong: summary (${zodSays(schema, answer, "summary")}).`,
    );
  });

  it("names a field inside a list by its whole path", () => {
    const schema = z.object({ steps: z.array(z.object({ title: z.string().min(1) })) });

    const answer = { steps: [{ title: "" }] };

    expect(refusalOf(OPENING, errorOf(schema, answer))).toBe(
      `${OPENING} What was wrong: steps.0.title (${zodSays(schema, answer, "steps.0.title")}).`,
    );
  });

  it("speaks of the answer as a whole when the problem has no path", () => {
    const schema = z.object({});

    expect(refusalOf(OPENING, errorOf(schema, "done"))).toBe(
      `${OPENING} What was wrong: the answer as a whole (${zodSays(schema, "done")}).`,
    );
  });

  it("tells three problems, and counts the others", () => {
    const missing = (field: string) => zodSays(fourFields, {}, field);

    expect(refusalOf(OPENING, errorOf(fourFields, {}))).toBe(
      `${OPENING} What was wrong: a (${missing("a")}); b (${missing("b")}); c (${missing("c")}); and 1 more.`,
    );
    expect(refusalOf(OPENING, errorOf(fourFields, { d: "" }))).toBe(
      `${OPENING} What was wrong: a (${missing("a")}); b (${missing("b")}); c (${missing("c")}).`,
    );
  });

  it("is cut to the length of the reason of an event", () => {
    const told = refusalOf("x".repeat(600), errorOf(z.object({}), "done"));

    expect(told).toHaveLength(500);
    expect(told.endsWith(" [cut]")).toBe(true);
  });
});

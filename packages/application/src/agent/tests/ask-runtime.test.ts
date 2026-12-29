import { InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { policy } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { handClock } from "../../testing/clocks.ts";
import { MARK_OF_PRINTED_KEY, PRINTED_KEY } from "../../testing/printed-keys.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { refusalOf, waitUntil } from "../ask-runtime.ts";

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

  it("holds no key when the answer named a field by one", () => {
    const answer = { [PRINTED_KEY]: "leaked" };
    const { error } = z.strictObject({}).safeParse(answer);
    expect(JSON.stringify(error?.issues)).toContain(PRINTED_KEY);
    expect(refusalOf(OPENING, errorOf(z.strictObject({}), answer))).toBe(MARK_OF_PRINTED_KEY);
  });

  it("is cut to the length of the reason of an event", () => {
    const told = refusalOf("x".repeat(600), errorOf(z.object({}), "done"));

    expect(told).toHaveLength(500);
    expect(told.endsWith(" [cut]")).toBe(true);
  });
});

describe("the wait for a runtime that refused work", () => {
  it("ends at the instant it named, or after the longest hold of the policy, or after its pause when it named none", async () => {
    const named = fc.option(fc.integer({ min: 1, max: 3_000 }), { nil: undefined });
    await fc.assert(
      fc.property(policy, named, (limits, minutes) => {
        const clock = handClock();
        const now = clock.now();
        const told = minutes === undefined ? undefined : InstantSchema.parse(now + minutes * MS_PER_MINUTE);
        const { retryMinutes, longestHoldMinutes } = limits.quota;
        const waited = minutes === undefined ? retryMinutes : Math.min(minutes, longestHoldMinutes);
        expect(waitUntil({ clock, policy: limits }, told)).toBe(now + waited * MS_PER_MINUTE);
      }),
    );
  });
});

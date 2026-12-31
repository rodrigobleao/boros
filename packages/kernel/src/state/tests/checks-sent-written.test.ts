import { describe, expect, it } from "vitest";
import { EffectIdSchema } from "../../shared/ids.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";

const sent = { purpose: "step", commit: commitNumber(9), round: EffectIdSchema.parse("effect-7") } as const;
const checksSent = { type: "ChecksSent", ...sent } as const;
const recordChecksSent = { type: "RecordChecksSent", ask: 4, ...sent } as const;

describe("what is written of checks that were sent", () => {
  const longestId = "e".repeat(64);
  const written = [
    { form: "the event", schema: StreamEventSchema, whole: checksSent },
    { form: "the command", schema: StreamCommandSchema, whole: recordChecksSent },
  ] as const;

  it.each(written)("is in $form the purpose, the commit and the round", ({ schema, whole }) => {
    for (const within of [{}, { purpose: "change" }, { purpose: "integration" }, { round: longestId }]) {
      expect(schema.parse({ ...whole, ...within })).toStrictEqual({ ...whole, ...within });
    }
  });

  it.each([
    { purpose: "entry" },
    { purpose: undefined },
    { commit: "main" },
    { commit: undefined },
    { round: `${longestId}e` },
    { round: "effect 7" },
    { round: undefined },
  ])("is refused in the event and in the command with %j", (wrong) => {
    for (const { schema, whole } of written) {
      expect(schema.safeParse({ ...whole, ...wrong }).success).toBe(false);
    }
  });

  it("names in the command the ask that it is about", () => {
    const { ask: _ask, ...withoutAsk } = recordChecksSent;
    expect(StreamCommandSchema.safeParse(withoutAsk).success).toBe(false);
  });
});

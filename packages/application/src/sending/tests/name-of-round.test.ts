import { EffectIdSchema, EffectSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type CheckOnTrunk, CheckOnTrunkSchema } from "../../merge/check-on-trunk.ts";
import { sequentialIds } from "../../testing/clocks.ts";
import { SHOP } from "../../testing/rounds-asked.ts";
import { nameRoundInLine } from "../name-of-round.ts";

const ids = sequentialIds();
const id = EffectIdSchema.parse("of-books");
const pending = {
  id,
  stream: StreamIdSchema.parse("books"),
  origin: SHOP,
  effect: EffectSchema.parse({ kind: "AwaitChecks", ask: 3, purpose: "change" }),
};

const checkWith = (kind: "red" | "passed", gate: string, returned: readonly string[]): CheckOnTrunk =>
  CheckOnTrunkSchema.parse({
    ...SHOP,
    kind,
    trunk: "a".repeat(40),
    gate,
    timesAsked: 1,
    waiting: ["of-books"],
    returned,
    foundAt: 1,
    askedAt: 1,
    printed: "1 failed",
  });

const nameAfter = (times: number) => ids.of(JSON.stringify(["of-books", times]));

describe("the name of a round in the line", () => {
  it.each<{ when: string; checks: CheckOnTrunk[]; name: string }>([
    { when: "no check refused a trunk", checks: [], name: "of-books" },
    {
      when: "only another came back from a wait",
      checks: [checkWith("red", "verify", ["of-maps"])],
      name: "of-books",
    },
    {
      when: "it came back since the trunk moved",
      checks: [checkWith("red", "verify", ["of-maps", "of-books"])],
      name: nameAfter(1),
    },
    {
      when: "it came back since the check passes",
      checks: [checkWith("passed", "verify", ["of-books"])],
      name: nameAfter(1),
    },
    {
      when: "it came back from two checks, and twice from one of them",
      checks: [
        checkWith("red", "verify", ["of-books", "of-maps", "of-books"]),
        checkWith("passed", "static", ["of-books"]),
      ],
      name: nameAfter(3),
    },
  ])("is $name when $when", ({ checks, name }) => {
    expect(nameRoundInLine({ ids }, pending, checks)).toBe(name);
  });
});

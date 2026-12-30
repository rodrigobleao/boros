import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { policy } from "../../testing/arbitraries.ts";
import { markRiskPatternsToCome } from "../../testing/patterns-to-come.ts";
import { CHANGES } from "../../testing/walk.ts";
import { assess, RiskSchema, tierOfPath } from "../risk.ts";

const risk = fc.oneof(
  policy.map((limits) => limits.risk),
  fc.constant(RiskSchema.parse({})),
);
const marks = fc.array(fc.boolean(), { minLength: 1, maxLength: 40 });

describe("a pattern marked as one whose files are to come", () => {
  it("changes no assessment, whichever patterns are marked", async () => {
    await fc.assert(
      fc.property(risk, marks, fc.constantFrom(...CHANGES), (given, drawn, change) => {
        const plain = markRiskPatternsToCome(given, () => false);
        const marked = markRiskPatternsToCome(given, (place) => drawn[place % drawn.length] === true);
        expect(assess(change, marked)).toEqual(assess(change, plain));
        for (const path of change.paths) expect(tierOfPath(path, marked)).toBe(tierOfPath(path, plain));
      }),
    );
  });

  it("sets the tier of a file that a rule names", () => {
    const rules = [{ tier: "T3", paths: [{ path: "apps/shop/**", toCome: true }] }];
    const marked = RiskSchema.parse({ rules });
    expect(tierOfPath("apps/shop/cart.ts", marked)).toBe("T3");
    expect(tierOfPath("apps/other/cart.ts", marked)).toBe("T1");
  });

  it("holds a file for a judge, and a file for a test", () => {
    const judges = {
      paths: [{ path: "checks/**", toCome: true }],
      tests: [{ path: "proofs/**", toCome: true }],
    };
    const change = {
      paths: ["checks/a.ts", "proofs/b.ts", "src/c.ts"],
      lines: 3,
      tookFrom: ["proofs/b.ts", "src/c.ts"],
    };
    expect(assess(change, RiskSchema.parse({ judges }))).toEqual({
      tier: "T2",
      because: "checks/a.ts decides how a change is judged.",
      judges: { checks: ["checks/a.ts"], tests: ["proofs/b.ts"] },
    });
  });
});

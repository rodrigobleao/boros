import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assess, isAtLeast, RiskSchema, type Tier, TierSchema } from "../risk.ts";

const usual = RiskSchema.parse({});
const judgesAtT3 = RiskSchema.parse({ judges: { tier: "T3" } });

const tierOfJudges = fc.constantFrom<Tier>(...TierSchema.options);
const otherFiles = fc.shuffledSubarray([
  "README.md",
  "src/model.ts",
  "src/model.test.ts",
  "package.json",
  "pnpm-lock.yaml",
  "db/migrations/0001.sql",
  ".env.production",
]);

describe("a change to the settings that the session of an agent loads", () => {
  it.each([".mcp.json", ".vscode/settings.json"])(
    "is at least at the tier of the judges and names %s, whatever else it holds",
    async (settings) => {
      await fc.assert(
        fc.property(
          otherFiles,
          otherFiles,
          fc.nat({ max: 1_000 }),
          tierOfJudges,
          (before, after, lines, tier) => {
            const paths = [...new Set([...before, settings, ...after])];
            const assessed = assess({ paths, lines }, RiskSchema.parse({ judges: { tier } }));
            expect(isAtLeast(assessed.tier, tier)).toBe(true);
            expect(assessed.judges?.checks).toContain(settings);
          },
        ),
      );
    },
  );

  it.each([".mcp.json", ".vscode/settings.json", ".vscode/tasks.json"])(
    "is at the tier of the judges when it holds %s alone",
    (settings) => {
      const assessed = {
        because: `${settings} decides how a change is judged.`,
        judges: { checks: [settings], tests: [] },
      };
      expect(assess({ paths: [settings], lines: 1 }, usual)).toEqual({ tier: "T2", ...assessed });
      expect(assess({ paths: [settings], lines: 1 }, judgesAtT3)).toEqual({ tier: "T3", ...assessed });
    },
  );
});

describe("a change to a lockfile", () => {
  it.each(["pnpm-lock.yaml", "package-lock.json", "yarn.lock"])(
    "is T2 when it holds %s, which is not a judge, whatever the tier of the judges",
    (lockfile) => {
      const assessed = { tier: "T2", because: `${lockfile} is T2.` };
      for (const risk of [usual, judgesAtT3]) {
        expect(assess({ paths: [lockfile], lines: 1 }, risk)).toEqual(assessed);
        expect(assess({ paths: ["src/model.ts", lockfile], lines: 30 }, risk)).toEqual(assessed);
      }
    },
  );

  it("is at the tier of the judges when the policy names the lockfile among them", () => {
    const named = RiskSchema.parse({ judges: { tier: "T3", paths: ["pnpm-lock.yaml"] } });
    expect(assess({ paths: ["pnpm-lock.yaml"], lines: 1 }, named)).toEqual({
      tier: "T3",
      because: "pnpm-lock.yaml decides how a change is judged.",
      judges: { checks: ["pnpm-lock.yaml"], tests: [] },
    });
  });
});

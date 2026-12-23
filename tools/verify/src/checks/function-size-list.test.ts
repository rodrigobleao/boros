import { describe, expect, it } from "vitest";
import { functionSizeListFindings } from "./function-size-list.ts";

function biomeConfigurationHoldingFunctionSizeFor(patterns: readonly string[]): string {
  return JSON.stringify({
    overrides: [
      { includes: ["packages/kernel/**"], linter: { rules: { style: { noRestrictedGlobals: "error" } } } },
      { includes: ["docs/**"], formatter: { enabled: false } },
      {
        includes: patterns,
        linter: { rules: { complexity: { noExcessiveLinesPerFunction: { level: "error" } } } },
      },
    ],
  });
}

describe("the paths that Biome holds the size of a function for", () => {
  it("are none while no prefix is enrolled", () => {
    expect(functionSizeListFindings(biomeConfigurationHoldingFunctionSizeFor([]), [])).toEqual([]);
  });

  it("are every enrolled folder followed by two stars, in the order of the enrolment", () => {
    const configuration = biomeConfigurationHoldingFunctionSizeFor(["tools/verify/**", "lint-rules/**"]);

    expect(functionSizeListFindings(configuration, ["tools/verify/", "lint-rules/"])).toEqual([]);
  });

  it("are an enrolled file as it is written, since Biome reads no stars after the name of a file", () => {
    const configuration = biomeConfigurationHoldingFunctionSizeFor(["vitest.config.ts"]);

    expect(functionSizeListFindings(configuration, ["vitest.config.ts"])).toEqual([]);
  });

  it("are refused when a prefix was enrolled and Biome was not told, and the refusal shows both lists", () => {
    const configuration = biomeConfigurationHoldingFunctionSizeFor(["tools/verify/**"]);

    expect(functionSizeListFindings(configuration, ["tools/verify/", "lint-rules/"])).toEqual([
      {
        rule: "boros/function-size-list",
        where: "biome.json",
        problem:
          "Biome holds the limit of lines of a function for [tools/verify/**], and tools/verify/src/checks/swept.ts enrols [tools/verify/**, lint-rules/**].",
        fix: "Give the override that sets noExcessiveLinesPerFunction one pattern for each prefix of SWEPT_PATH_PREFIXES in the same order: a folder followed by **, a file as it is.",
      },
    ]);
  });

  it("are refused when Biome holds the size for a path that is not enrolled", () => {
    const configuration = biomeConfigurationHoldingFunctionSizeFor(["tools/verify/**"]);

    expect(functionSizeListFindings(configuration, []).map((finding) => finding.rule)).toEqual([
      "boros/function-size-list",
    ]);
  });

  it("are refused when the pattern of a prefix does not reach every file under it", () => {
    const configuration = biomeConfigurationHoldingFunctionSizeFor(["tools/verify/"]);

    expect(functionSizeListFindings(configuration, ["tools/verify/"]).map((finding) => finding.rule)).toEqual(
      ["boros/function-size-list"],
    );
  });

  it("are refused in another order than the enrolment", () => {
    const configuration = biomeConfigurationHoldingFunctionSizeFor(["lint-rules/**", "tools/verify/**"]);

    expect(
      functionSizeListFindings(configuration, ["tools/verify/", "lint-rules/"]).map(
        (finding) => finding.rule,
      ),
    ).toEqual(["boros/function-size-list"]);
  });

  it("are none in a configuration with no override, which holds while nothing is enrolled", () => {
    expect(functionSizeListFindings("{}", [])).toEqual([]);
    expect(functionSizeListFindings("{}", ["tools/verify/"]).map((finding) => finding.problem)).toEqual([
      "Biome holds the limit of lines of a function for [], and tools/verify/src/checks/swept.ts enrols [tools/verify/**].",
    ]);
  });
});

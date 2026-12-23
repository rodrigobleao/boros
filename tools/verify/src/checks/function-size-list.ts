import { z } from "zod";
import type { Finding } from "../finding.ts";
import { SWEPT_LIST_PATH } from "./swept.ts";

export const BIOME_CONFIGURATION_PATH = "biome.json";

const END_OF_FOLDER_PREFIX = "/";
const PATTERN_FOR_EVERY_FILE_BELOW = "**";

function patternBiomeReadsForPrefix(prefix: string): string {
  return prefix.endsWith(END_OF_FOLDER_PREFIX) ? `${prefix}${PATTERN_FOR_EVERY_FILE_BELOW}` : prefix;
}

const BiomeConfigurationSchema = z.object({
  overrides: z
    .array(
      z.object({
        includes: z.array(z.string()).optional(),
        linter: z
          .object({
            rules: z
              .object({
                complexity: z.object({ noExcessiveLinesPerFunction: z.unknown().optional() }).optional(),
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

function patternsBiomeHoldsFunctionSizeFor(biomeConfigurationJson: string): string[] {
  const configuration = BiomeConfigurationSchema.parse(JSON.parse(biomeConfigurationJson));
  return (configuration.overrides ?? [])
    .filter((override) => override.linter?.rules?.complexity?.noExcessiveLinesPerFunction !== undefined)
    .flatMap((override) => override.includes ?? []);
}

export function functionSizeListFindings(
  biomeConfigurationJson: string,
  sweptPathPrefixes: readonly string[],
): Finding[] {
  const patternsBiomeHolds = patternsBiomeHoldsFunctionSizeFor(biomeConfigurationJson);
  const patternsOfSweptPrefixes = sweptPathPrefixes.map(patternBiomeReadsForPrefix);
  if (patternsBiomeHolds.join(" ") === patternsOfSweptPrefixes.join(" ")) return [];
  return [
    {
      rule: "boros/function-size-list",
      where: BIOME_CONFIGURATION_PATH,
      problem: `Biome holds the limit of lines of a function for [${patternsBiomeHolds.join(", ")}], and ${SWEPT_LIST_PATH} enrols [${patternsOfSweptPrefixes.join(", ")}].`,
      fix: "Give the override that sets noExcessiveLinesPerFunction one pattern for each prefix of SWEPT_PATH_PREFIXES in the same order: a folder followed by **, a file as it is.",
    },
  ];
}

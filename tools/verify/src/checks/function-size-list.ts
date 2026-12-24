import { z } from "zod";
import type { Finding } from "../finding.ts";
import { SWEPT_LIST_PATH } from "./swept.ts";

export const BIOME_CONFIGURATION_PATH = "biome.json";

const END_OF_FOLDER_PREFIX = "/";
const PATTERN_FOR_EVERY_FILE_BELOW = "**";
const PATTERNS_LEAVING_OUT_FILES_OF_CASES = ["!**/*.test.ts", "!**/testing/**"];
const LEVEL_THAT_HOLDS_NOTHING = "off";

function patternBiomeReadsForPrefix(prefix: string): string {
  return prefix.endsWith(END_OF_FOLDER_PREFIX) ? `${prefix}${PATTERN_FOR_EVERY_FILE_BELOW}` : prefix;
}

const LevelOfRuleSchema = z.union([z.string(), z.object({ level: z.string() })]);

const BiomeConfigurationSchema = z.object({
  overrides: z
    .array(
      z.object({
        includes: z.array(z.string()).optional(),
        linter: z
          .object({
            rules: z
              .object({
                complexity: z
                  .object({ noExcessiveLinesPerFunction: LevelOfRuleSchema.optional() })
                  .optional(),
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

type BlockOfFunctionSize = Readonly<{ includes: readonly string[]; holdsSize: boolean }>;

function levelOfRule(level: z.infer<typeof LevelOfRuleSchema>): string {
  return typeof level === "string" ? level : level.level;
}

function blocksBiomeHoldsFunctionSizeIn(biomeConfigurationJson: string): BlockOfFunctionSize[] {
  const configuration = BiomeConfigurationSchema.parse(JSON.parse(biomeConfigurationJson));
  return (configuration.overrides ?? []).flatMap((override) => {
    const level = override.linter?.rules?.complexity?.noExcessiveLinesPerFunction;
    if (level === undefined) return [];
    return [
      { includes: override.includes ?? [], holdsSize: levelOfRule(level) !== LEVEL_THAT_HOLDS_NOTHING },
    ];
  });
}

export function patternsOfBlockForPrefix(prefix: string): string[] {
  return [patternBiomeReadsForPrefix(prefix), ...PATTERNS_LEAVING_OUT_FILES_OF_CASES];
}

function describeBlocks(listOfIncludes: readonly (readonly string[])[]): string {
  return listOfIncludes.map((includes) => `[${includes.join(", ")}]`).join(" ");
}

function refuseBlocksOutOfPlannedOrder(
  blocks: readonly BlockOfFunctionSize[],
  plannedSweepOrder: readonly string[],
): Finding[] {
  const includesOfBlocks = describeBlocks(blocks.map((block) => block.includes));
  const includesOfPlannedOrder = describeBlocks(plannedSweepOrder.map(patternsOfBlockForPrefix));
  if (includesOfBlocks === includesOfPlannedOrder) return [];
  return [
    {
      rule: "boros/function-size-list",
      where: BIOME_CONFIGURATION_PATH,
      problem: `Biome sets the limit of lines of a function in the blocks ${includesOfBlocks || "[]"}, and the planned order of ${SWEPT_LIST_PATH} asks for the blocks ${includesOfPlannedOrder || "[]"}.`,
      fix: "Give each prefix of the planned order, in the same order, one override of its own that sets noExcessiveLinesPerFunction: its includes are the prefix, a folder followed by ** and a file as it is, then the two patterns that leave out test files and folders named testing.",
    },
  ];
}

function refuseMarkInOneFileOnly(prefix: string, isSwept: boolean): Finding {
  const markedSwept = isSwept ? SWEPT_LIST_PATH : BIOME_CONFIGURATION_PATH;
  const markedPlanned = isSwept ? BIOME_CONFIGURATION_PATH : SWEPT_LIST_PATH;
  return {
    rule: "boros/function-size-mark",
    where: BIOME_CONFIGURATION_PATH,
    problem: `The prefix ${prefix} is marked swept in ${markedSwept} and not in ${markedPlanned}.`,
    fix: `Enrol a prefix in both files in one change: swept: true in its block of ${SWEPT_LIST_PATH}, and a level other than ${LEVEL_THAT_HOLDS_NOTHING} in its block of ${BIOME_CONFIGURATION_PATH}.`,
  };
}

export function functionSizeListFindings(
  biomeConfigurationJson: string,
  sweptPathPrefixes: readonly string[],
  plannedSweepOrder: readonly string[],
): Finding[] {
  const blocks = blocksBiomeHoldsFunctionSizeIn(biomeConfigurationJson);
  const blocksOutOfOrder = refuseBlocksOutOfPlannedOrder(blocks, plannedSweepOrder);
  if (blocksOutOfOrder.length > 0) return blocksOutOfOrder;
  const holdsSizeOfEachBlock = new Map<string, boolean>(
    blocks.map(({ includes, holdsSize }) => [describeBlocks([includes]), holdsSize]),
  );
  return plannedSweepOrder.flatMap((prefix) => {
    const isSwept = sweptPathPrefixes.includes(prefix);
    const holdsSize = holdsSizeOfEachBlock.get(describeBlocks([patternsOfBlockForPrefix(prefix)]));
    return holdsSize === isSwept ? [] : [refuseMarkInOneFileOnly(prefix, isSwept)];
  });
}

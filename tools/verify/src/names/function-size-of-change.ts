import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import type { Finding } from "../finding.ts";
import { canFileDeclareTests } from "./file-kinds.ts";
import { NAMES_NOT_COMMENTS_SKILL_PATH } from "./skill.ts";

export type LinesOfEachPath = ReadonlyMap<string, ReadonlySet<number>>;

const BIOME_OF_THIS_REPOSITORY = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "node_modules",
  ".bin",
  "biome",
);

const RULE_OF_FUNCTION_SIZE = "complexity/noExcessiveLinesPerFunction";

const ReportOfBiomeSchema = z.object({
  diagnostics: z.array(
    z.object({
      category: z.string(),
      message: z.string(),
      location: z.object({ path: z.string(), start: z.object({ line: z.number() }) }),
    }),
  ),
});

function reportOfFunctionSize(repositoryRoot: string, paths: readonly string[]) {
  const biome = spawnSync(
    BIOME_OF_THIS_REPOSITORY,
    ["lint", `--only=${RULE_OF_FUNCTION_SIZE}`, "--reporter=json", ...paths],
    { cwd: repositoryRoot, encoding: "utf8" },
  );
  if (biome.stdout === "") throw new Error(`Biome gave no report of the size of functions: ${biome.stderr}`);
  return ReportOfBiomeSchema.parse(JSON.parse(biome.stdout)).diagnostics;
}

export function functionSizeFindingsOnLines(repositoryRoot: string, linesHeld: LinesOfEachPath): Finding[] {
  const paths = [...linesHeld.keys()].filter((path) => !canFileDeclareTests(path));
  if (paths.length === 0) return [];
  const placesHeld = new Set(
    [...linesHeld].flatMap(([path, lines]) => [...lines].map((line) => `${path}:${line}`)),
  );
  return reportOfFunctionSize(repositoryRoot, paths)
    .filter((diagnostic) => diagnostic.category.endsWith(RULE_OF_FUNCTION_SIZE))
    .filter(({ location }) => placesHeld.has(`${location.path}:${location.start.line}`))
    .map(({ message, location }) => ({
      rule: "boros/function-size",
      where: `${location.path}:${location.start.line}`,
      problem: `${message} Biome counts the lines of the function that starts here, blank lines left out.`,
      fix: `Split the function where a part has a name of its own, as ${NAMES_NOT_COMMENTS_SKILL_PATH} tells under "Splitting a function".`,
    }));
}

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";

const BIOME_PROGRAM = join(import.meta.dirname, "..", "..", "..", "node_modules", ".bin", "biome");
const RULE_OF_FUNCTION_SIZE = "complexity/noExcessiveLinesPerFunction";
const EXIT_OF_BIOME_THAT_HELD = 0;

const ReportOfBiomeSchema = z.object({
  diagnostics: z.array(
    z.object({
      category: z.string(),
      location: z.object({ path: z.string(), start: z.object({ line: z.number() }) }),
    }),
  ),
});

export function formatFilesWithBiome(root: string, paths: readonly string[]): void {
  if (paths.length === 0) return;
  const run = spawnSync(BIOME_PROGRAM, ["format", "--write", "--no-errors-on-unmatched", ...paths], {
    cwd: root,
    encoding: "utf8",
  });
  if (run.status !== EXIT_OF_BIOME_THAT_HELD)
    throw new Error(`Biome could not format the files: ${run.stderr}`);
}

export function functionsOverTheLimitOfLines(root: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const run = spawnSync(
    BIOME_PROGRAM,
    [
      "lint",
      `--only=${RULE_OF_FUNCTION_SIZE}`,
      "--reporter=json",
      "--max-diagnostics=none",
      "--no-errors-on-unmatched",
      ...paths,
    ],
    { cwd: root, encoding: "utf8" },
  );
  return ReportOfBiomeSchema.parse(JSON.parse(run.stdout))
    .diagnostics.filter((diagnostic) => diagnostic.category.endsWith(RULE_OF_FUNCTION_SIZE))
    .map(({ location }) => `${location.path}:${location.start.line}`);
}

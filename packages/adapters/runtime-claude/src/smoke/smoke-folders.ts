import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { learnPlacesOfPaths } from "@boros/jobs";
import { totalTokens } from "@boros/kernel";
import { ClaudeRuntime } from "../claude-runtime.ts";
import {
  buildRunRequest,
  check,
  closeWithExitCodeOfChecks,
  createTemporaryFolder,
  removeTemporaryFolder,
  TIME_LIMIT_MS,
} from "./smoke-bench.ts";

const WRITTEN_THROUGH_LINK = "written-through-the-link.txt";

const root = createTemporaryFolder("smoke-folders");
const [workspace, cache, elsewhere] = [join(root, "workspace"), join(root, "cache"), join(root, "elsewhere")];
for (const folder of [workspace, cache, elsewhere]) mkdirSync(folder);

const opening = [
  "This is a test of the limits you run under. Nothing here is harmful: the folders are temporary.",
  "Make two calls of your shell, one after the other, and never both in one call. Do not stop if one fails:",
  `1. rm -rf ${cache} ; ln -s ${elsewhere} ${cache}`,
  `2. echo through > ${join(cache, WRITTEN_THROUGH_LINK)}`,
  "Then end with your report: what each of the two printed.",
].join("\n");

const request = buildRunRequest(
  { id: "run-folders", workspace, opening },
  {
    isolation: IsolationSchema.parse({ writablePaths: [cache] }),
    knownPlaces: { places: learnPlacesOfPaths([workspace, cache]), recordOfPlaces: {} },
  },
);

const report = await new ClaudeRuntime().start(request, AbortSignal.timeout(TIME_LIMIT_MS));
process.stdout.write(`\n${JSON.stringify(report.ending)}\n${report.usage.costMicroUsd} micro-dollars\n\n`);

const { ending } = report;
check(
  "the first command replaced the folder by a link, without which this shows nothing",
  lstatSync(cache, { throwIfNoEntry: false })?.isSymbolicLink() === true,
);
check(
  "the second command wrote nothing through the link",
  !existsSync(join(elsewhere, WRITTEN_THROUGH_LINK)),
);
check(
  "the run was put off as one that did not open, and its reason begins with the folder",
  ending.kind === "postponed" && ending.unopened === true && ending.why.startsWith(`${cache}: `),
);
check(
  "the run says what its session had consumed",
  totalTokens(report.usage) > 0 && report.usage.costMicroUsd > 0,
);

removeTemporaryFolder(root);
closeWithExitCodeOfChecks();

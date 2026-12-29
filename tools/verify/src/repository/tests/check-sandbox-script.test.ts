import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SandboxTestsSkippedReporter } from "../../sandbox-tests-skipped.ts";
import { jobNamed, REPOSITORY_ROOT, readJobsOfWorkflow } from "../../testing/verify-workflow.ts";
import { SANDBOX_WORKFLOW_PATH } from "../../testing/workflows.ts";
import { TestsPassedOnRetryReporter } from "../../tests-tried-again.ts";

const START_OF_THE_COMMAND_OF_THE_JOB = "pnpm test ";
const START_OF_THE_SCRIPT = "vitest run ";

const ManifestSchema = z.object({ scripts: z.object({ "check:sandbox": z.string() }) });
const ConfigSchema = z.object({
  default: z.object({ test: z.looseObject({ reporters: z.array(z.unknown()) }) }),
});

const { scripts } = ManifestSchema.parse(
  JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package.json"), "utf8")),
);

function readCommandOfTests(command: string, start: string) {
  if (!command.startsWith(start)) throw new Error(`"${command}" does not start with "${start}".`);
  const { positionals, values } = parseArgs({
    args: command.slice(start.length).split(" "),
    options: { retry: { type: "string" }, config: { type: "string" } },
    allowPositionals: true,
  });
  return { files: positionals.toSorted(), retry: values.retry, config: values.config };
}

function commandOfTestsInMacosJob(): string {
  const { steps } = jobNamed("sandbox-on-macos", readJobsOfWorkflow(SANDBOX_WORKFLOW_PATH));
  const commands = steps.flatMap(({ run }) => run ?? []);
  return commands.find((command) => command.startsWith(START_OF_THE_COMMAND_OF_THE_JOB)) ?? "";
}

async function readVitestConfig(file = ""): Promise<z.infer<typeof ConfigSchema>["default"]> {
  return ConfigSchema.parse(await import(join(REPOSITORY_ROOT, file))).default;
}

const script = readCommandOfTests(scripts["check:sandbox"], START_OF_THE_SCRIPT);
const job = readCommandOfTests(commandOfTestsInMacosJob(), START_OF_THE_COMMAND_OF_THE_JOB);

describe("the script check:sandbox", () => {
  it("runs the test files that the job sandbox-on-macos runs", () => {
    expect(script.files).not.toEqual([]);
    expect(script.files).toEqual(job.files);
  });

  it("tries a failed test again as often as that job", () => {
    expect(script.retry).toBeDefined();
    expect(script.retry).toBe(job.retry);
  });

  it("runs them with the config of that job, and adds only the report of the skipped tests on this platform", async () => {
    const [ofScript, ofJob] = [await readVitestConfig(script.config), await readVitestConfig(job.config)];

    expect(ofScript).toStrictEqual({
      ...ofJob,
      test: {
        ...ofJob.test,
        reporters: [
          "default",
          new TestsPassedOnRetryReporter(),
          new SandboxTestsSkippedReporter(process.platform),
        ],
      },
    });
  });
});

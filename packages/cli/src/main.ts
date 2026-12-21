import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Application, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { overview, RequestSchema, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { DEFAULT_DATA_DIR, EXIT_FAILED, EXIT_OK, EXIT_USAGE, USAGE } from "./constants.ts";

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

type Invocation = {
  readonly command: string | undefined;
  readonly argument: string | undefined;
  readonly dataDir: string;
  readonly projectFile: string | undefined;
};

function invocation(): Invocation {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { data: { type: "string" }, project: { type: "string" } },
  });
  const [command, argument] = positionals;
  return {
    command,
    argument,
    dataDir: resolve(values.data ?? DEFAULT_DATA_DIR),
    projectFile: values.project,
  };
}

async function carryOut(asked: Invocation, app: Application, project: ProjectConfig): Promise<number> {
  switch (asked.command) {
    case "submit": {
      if (!asked.argument) return EXIT_USAGE;
      const { stream, result } = submit(app, project, RequestSchema.parse(readJson(asked.argument)));
      say(`${stream}  ${result.kind}`);
      return result.kind === "accepted" || result.kind === "duplicate" ? EXIT_OK : EXIT_FAILED;
    }
    case "run":
      await work(app, asked.dataDir);
      for (const line of overview(app)) say(line);
      return EXIT_OK;
    case "status":
      for (const line of overview(app)) say(line);
      return EXIT_OK;
    default:
      return EXIT_USAGE;
  }
}

async function main(): Promise<number> {
  const asked = invocation();
  if (!asked.command || !asked.projectFile) return EXIT_USAGE;
  const written = ProjectConfigSchema.parse(readJson(asked.projectFile));
  // Git runs inside the repository, so every path it is given must not depend on where boros was started.
  const project = { ...written, repository: resolve(written.repository) };
  const app = compose({ dataDir: asked.dataDir, project });
  try {
    return await carryOut(asked, app, project);
  } finally {
    app.store.close();
  }
}

try {
  const code = await main();
  if (code === EXIT_USAGE) process.stderr.write(USAGE);
  process.exitCode = code;
} catch (error) {
  process.stderr.write(`boros: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = EXIT_FAILED;
}

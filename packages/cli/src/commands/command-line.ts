import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { ACCESS_FILE, DEFAULT_DATA_DIR, EXIT_FAILED } from "../constants.ts";
import { DEFAULT_LISTEN } from "../service/serve.ts";
import {
  carryOutCommandOfProject,
  type HandedToCommand,
  type Invocation,
  makeTokenForApi,
  type PartsOfCommandLine,
  parseJsonOfFile,
  restoreBackupOfProjects,
} from "./command-table.ts";
import { printUsageAndRefuse } from "./given.ts";
import { Opening } from "./installed.ts";
import { sayTroublesOfInstalledService } from "./service-troubles.ts";

export type OutputsOfCommandLine = {
  readonly writeOutput: (text: string) => void;
  readonly writeErrorOutput: (text: string) => void;
};

const OPTIONS_OF_COMMAND_LINE = {
  data: { type: "string" },
  project: { type: "string", multiple: true },
  policy: { type: "string" },
  wait: { type: "boolean", default: false },
  why: { type: "string" },
  commit: { type: "string" },
  days: { type: "string" },
  json: { type: "boolean", default: false },
  order: { type: "boolean", default: false },
  rehearse: { type: "boolean" },
  access: { type: "string" },
  listen: { type: "string" },
  name: { type: "string" },
} as const;

export function readInvocation(words: readonly string[]): Invocation {
  const { values, positionals } = parseArgs({
    args: words,
    allowPositionals: true,
    options: OPTIONS_OF_COMMAND_LINE,
  });
  const [command, argument] = positionals;
  const dataDir = resolve(values.data ?? DEFAULT_DATA_DIR);
  return {
    command,
    argument,
    dataDir,
    projectFiles: values.project ?? [],
    policyFile: values.policy,
    wait: values.wait,
    why: values.why,
    commit: values.commit,
    days: values.days,
    json: values.json,
    order: values.order,
    rehearse: values.rehearse,
    accessFile: values.access ?? join(dataDir, ACCESS_FILE),
    listen: values.listen ?? DEFAULT_LISTEN,
    tokenName: values.name,
  };
}

function readProjectFile(path: string): ProjectConfig {
  const project = ProjectConfigSchema.parse(parseJsonOfFile(path));
  // why: git runs inside the repository, where a relative path would name another folder; held by "makes the path of the repository whole from the folder boros was started in"
  return { ...project, repository: resolve(project.repository) };
}

function carryOutCommandOfService({ asked, parts }: HandedToCommand): number {
  const machine = parts.thisMachine();
  const code = parts.service(asked.argument, asked, machine);
  if (asked.argument === "status") sayTroublesOfInstalledService(machine, parts.listTroublesKeptIn);
  return code;
}

async function carryOutInvocation(
  handed: HandedToCommand,
  writeErrorOutput: OutputsOfCommandLine["writeErrorOutput"],
): Promise<number> {
  const { asked, parts, say } = handed;
  const { command, dataDir, policyFile, listen } = asked;
  if (command === "token") return makeTokenForApi(handed);
  if (command === "service") return carryOutCommandOfService(handed);
  if (command === "doctor") return await parts.doctor(asked, say);
  const projects = asked.projectFiles.map(readProjectFile);
  if (command === "restore") return await restoreBackupOfProjects(handed, projects);
  const [project, ...others] = projects;
  if (!command || !project || (others.length > 0 && command !== "serve")) return printUsageAndRefuse();
  if (command === "init") return await parts.initiate(project, say);
  const openApplication = () => {
    const settings = parts.loadSettings(dataDir, policyFile);
    return parts.compose({ dataDir, project, others, settings, listen });
  };
  const opening = new Opening(command, dataDir, openApplication, writeErrorOutput);
  try {
    return await carryOutCommandOfProject(command, { ...handed, project, others, opening });
  } finally {
    await opening.close();
  }
}

export async function carryOutCommandLine(
  words: readonly string[],
  { writeOutput, writeErrorOutput }: OutputsOfCommandLine,
  parts: PartsOfCommandLine,
): Promise<number> {
  const sayLine = (line: string) => writeOutput(`${line}\n`);
  const complainOfFailure = (why: string) => writeErrorOutput(`boros: ${why}\n`);
  try {
    const handed = { asked: readInvocation(words), parts, say: sayLine, complain: complainOfFailure };
    return await carryOutInvocation(handed, writeErrorOutput);
  } catch (error) {
    complainOfFailure(error instanceof Error ? error.message : String(error));
    return EXIT_FAILED;
  }
}

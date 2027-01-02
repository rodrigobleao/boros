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
import { printUsageAndRefuse, refuseWithSentence } from "./given.ts";
import { type CommandThatAnswersForTrial, carriedOutWhileVersionIsHeld } from "./held-command.ts";
import { COMMANDS_THAT_HOLD_BACK } from "./hold-back.ts";
import { Opening } from "./installed.ts";
import { sayTroublesOfInstalledService } from "./service-troubles.ts";

export type OutputsOfCommandLine = {
  readonly writeOutput: (text: string) => void;
  readonly writeErrorOutput: (text: string) => void;
};

const OPTIONS_OF_COMMAND_LINE = {
  data: { type: "string" },
  all: { type: "boolean", default: false },
  project: { type: "string", multiple: true },
  policy: { type: "string" },
  wait: { type: "boolean", default: false },
  why: { type: "string" },
  commit: { type: "string" },
  days: { type: "string" },
  json: { type: "boolean", default: false },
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
  const [command, ...wordsAfterCommand] = positionals;
  const dataDir = resolve(values.data ?? DEFAULT_DATA_DIR);
  return {
    command,
    argument: wordsAfterCommand[0],
    wordsAfterCommand,
    all: values.all,
    dataDir,
    projectFiles: values.project ?? [],
    policyFile: values.policy,
    wait: values.wait,
    why: values.why,
    commit: values.commit,
    days: values.days,
    json: values.json,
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

const COMMANDS_OF_NO_PROJECT: ReadonlyMap<
  string | undefined,
  CommandThatAnswersForTrial<HandedToCommand>
> = new Map(
  Object.entries<CommandThatAnswersForTrial<HandedToCommand>>({
    token: carriedOutWhileVersionIsHeld(makeTokenForApi),
    service: carriedOutWhileVersionIsHeld(carryOutCommandOfService),
    doctor: carriedOutWhileVersionIsHeld(({ asked, parts, say }) => parts.doctor(asked, say)),
    restore: carriedOutWhileVersionIsHeld((handed) =>
      restoreBackupOfProjects(handed, handed.asked.projectFiles.map(readProjectFile)),
    ),
  }),
);

async function carryOutInvocation(
  handed: HandedToCommand,
  writeErrorOutput: OutputsOfCommandLine["writeErrorOutput"],
): Promise<number> {
  const { asked, parts } = handed;
  const { command, dataDir, policyFile, listen } = asked;
  if (command !== undefined && asked.all && !Object.hasOwn(COMMANDS_THAT_HOLD_BACK, command))
    return refuseWithSentence(`--all: ${command} does not take it, and only drain, pause and go do`);
  const commandOfNoProject = COMMANDS_OF_NO_PROJECT.get(command);
  if (commandOfNoProject) return await commandOfNoProject.carryOutUnlessHeld(handed);
  const projects = asked.projectFiles.map(readProjectFile);
  const [project, ...others] = projects;
  if (!command || !project || (others.length > 0 && command !== "serve")) return printUsageAndRefuse();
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

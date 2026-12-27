import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type Application,
  type ProjectConfig,
  ProjectConfigSchema,
  quotasOf,
  reportOn,
  type Steering,
  streamOf,
  summaryOver,
} from "@boros/application";
import { backup, type Rehearsal, rehearse, restore } from "./backup.ts";
import { overview, RequestSchema, reportLines, status, submit, tell, work } from "./commands.ts";
import { CLOCK, compose, withPartsOfServing } from "./compose.ts";
import {
  ACCESS_FILE,
  DEFAULT_DATA_DIR,
  DEFAULT_SUMMARY_DAYS,
  EXIT_FAILED,
  EXIT_OK,
  MAX_TOKEN_DAYS,
} from "./constants.ts";
import { doctor } from "./doctor.ts";
import { makeDataFolder } from "./folders.ts";
import { chooseTrunkFollowedWhileServing } from "./followed-project.ts";
import {
  answerUnreadableValue,
  commitGiven,
  printUsageAndRefuse,
  refuseWithSentence,
  streamGiven,
} from "./given.ts";
import { historyLines } from "./history.ts";
import { initiate } from "./init.ts";
import { Opening } from "./installed.ts";
import { sayKeptCommit, sayResult } from "./orders.ts";
import { quotaLines } from "./quota.ts";
import { overReportDays } from "./report-days.ts";
import { addressOf, addToken, DEFAULT_LISTEN, loadAccess, serve, USUAL_PACES } from "./serve.ts";
import { service, thisMachine } from "./service.ts";
import { loadSettings } from "./settings.ts";
import { stopAll, waitForSignalToStop } from "./stop.ts";
import { summaryLines } from "./summary.ts";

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
  readonly projectFiles: readonly string[];
  readonly policyFile: string | undefined;
  readonly wait: boolean;
  /** Why a stream is stopped, and the commit that is let into the trunk, when the command line says. */
  readonly why: string | undefined;
  readonly commit: string | undefined;
  /** A number of days, as it was written: how far back a report looks, or for how long a token works. */
  readonly days: string | undefined;
  readonly json: boolean;
  readonly rehearse: boolean | undefined;
  /** The file that says who may call the API. */
  readonly accessFile: string;
  readonly listen: string;
  /** The name that a new token goes by. */
  readonly tokenName: string | undefined;
};

function invocation(): Invocation {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      data: { type: "string" },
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
    },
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
    rehearse: values.rehearse,
    accessFile: values.access ?? join(dataDir, ACCESS_FILE),
    listen: values.listen ?? DEFAULT_LISTEN,
    tokenName: values.name,
  };
}

/** Serves the API until the process is told to end, by a signal. */
async function serveUntilTold({ asked, project, others, opening }: Asked): Promise<number> {
  // What it is told is read before the installation is opened: an address or an access file that is wrong starts nothing.
  addressOf(asked.listen);
  const access = loadAccess(asked.accessFile);
  const followedTrunk = chooseTrunkFollowedWhileServing(asked, [project, ...others]);
  const app = withPartsOfServing(opening.open(), asked.dataDir, asked.listen);
  const serving = await serve(app, asked.dataDir, access, asked.listen, ...USUAL_PACES, followedTrunk);
  // Until a listener is there, a signal ends the process at once, so it is there before the line that a caller waits for.
  const told = waitForSignalToStop();
  say(`listening on ${serving.url}`);
  await told;
  await serving.close();
  return EXIT_OK;
}

/** Says what the rehearsal of a backup found, and fails when it found a problem. */
function told(rehearsal: Rehearsal): number {
  for (const problem of rehearsal.problems) say(`problem: ${problem}`);
  if (rehearsal.problems.length > 0) return EXIT_FAILED;
  say(
    `the backup is good: ${rehearsal.streams} streams, ${rehearsal.events} events, ${rehearsal.merged} merged and found in the trunk`,
  );
  return EXIT_OK;
}

/** Makes a token. It needs no project: a token is a key to everything this boros serves. */
function mint(asked: Invocation): number {
  const name = asked.tokenName;
  if (!name) return printUsageAndRefuse();
  const days = asked.days === undefined ? undefined : Number(asked.days);
  const wrong = days !== undefined && (!Number.isInteger(days) || days <= 0 || days > MAX_TOKEN_DAYS);
  if (wrong) return refuseWithSentence(`--days takes a whole number of days, from 1 to ${MAX_TOKEN_DAYS}`);
  makeDataFolder(asked.dataDir);
  const token = addToken(asked.accessFile, { name, days }, CLOCK);
  say(token);
  return EXIT_OK;
}

/** A command as it was asked. Its application is opened only once its arguments are read: see Opening. */
type Asked = {
  readonly asked: Invocation;
  readonly project: ProjectConfig;
  readonly others: readonly ProjectConfig[];
  readonly opening: Opening<Application>;
};

/** Takes an order of the command line to the stream it names. */
async function order({ asked, project, opening }: Asked, command: Steering): Promise<number> {
  const stream = streamGiven(asked.argument);
  if (stream.kind !== "read") return answerUnreadableValue(stream);
  const app = opening.open();
  const result = await tell(app, project, stream.value, command);
  const code = sayResult(say, stream.value, result);
  await sayKeptCommit(say, app, project, stream.value, result);
  return code;
}

async function sayOverview(app: Application): Promise<number> {
  for (const line of await overview(app)) say(line);
  return EXIT_OK;
}

/**
 * What each command of the command line does. A command that needs a file answers a usage error without it.
 * A command reads all it is told before it opens the installation, so that what is wrong starts none.
 */
const COMMANDS: Readonly<Record<string, (asked: Asked) => Promise<number>>> = {
  async submit({ asked, project, opening }) {
    if (!asked.argument) return printUsageAndRefuse();
    const request = RequestSchema.parse(readJson(asked.argument));
    const { stream, result } = await submit(opening.open(), project, request);
    return sayResult(say, stream, result);
  },
  cancel: (given) =>
    order(given, { type: "CancelStream", ...(given.asked.why ? { why: given.asked.why } : {}) }),
  resume: (given) => order(given, { type: "ResumeStream" }),
  authorize(given) {
    const { commit } = given.asked;
    if (commit === undefined) return order(given, { type: "AuthorizeStream" });
    const head = commitGiven(commit);
    if (head.kind !== "read") return Promise.resolve(answerUnreadableValue(head));
    return order(given, { type: "AuthorizeStream", head: head.value });
  },
  async run({ asked, opening }) {
    await work(opening.open(), asked.dataDir, asked.wait);
    return sayOverview(opening.open());
  },
  async status({ project, opening }) {
    for (const line of await status(opening.open(), project)) say(line);
    return EXIT_OK;
  },
  async stop({ asked, opening }) {
    opening.check();
    const { worker, jobs } = await stopAll(asked.dataDir);
    say(`stopped ${jobs} under way${worker ? ", and the boros that was working" : ""}`);
    return EXIT_OK;
  },
  async quota({ opening }) {
    for (const line of quotaLines(await quotasOf(opening.open()))) say(line);
    return EXIT_OK;
  },
  serve: serveUntilTold,
  report: ({ asked, project, opening }) =>
    overReportDays(asked.days, async (days) => {
      const found = await reportOn(opening.open(), project, days);
      for (const line of asked.json ? [JSON.stringify(found)] : reportLines(found)) say(line);
      return EXIT_OK;
    }),
  summary: ({ asked, project, opening }) =>
    overReportDays(asked.days, async (days) => {
      const found = await summaryOver(opening.open(), project, days ?? DEFAULT_SUMMARY_DAYS);
      for (const line of asked.json ? [JSON.stringify(found)] : summaryLines(found)) say(line);
      return EXIT_OK;
    }),
  async history({ asked, project, opening }) {
    const stream = streamGiven(asked.argument);
    if (stream.kind !== "read") return answerUnreadableValue(stream);
    const found = await streamOf(opening.open(), project, stream.value);
    if (!found) {
      process.stderr.write(`boros: no stream ${stream.value} in project ${project.id}\n`);
      return EXIT_FAILED;
    }
    for (const line of historyLines(found.history)) say(line);
    return EXIT_OK;
  },
  async backup({ asked, project, opening }) {
    if (!asked.argument) return printUsageAndRefuse();
    opening.check();
    const made = await backup(asked.dataDir, [project], resolve(asked.argument), CLOCK.now());
    say(`backed up ${made.streams} streams and ${made.events} events to ${resolve(asked.argument)}`);
    return EXIT_OK;
  },
  async rehearse({ asked, project }) {
    if (!asked.argument) return printUsageAndRefuse();
    return told(await rehearse(resolve(asked.argument), { [project.id]: project.trunk }));
  },
};

function carryOut(given: Asked): Promise<number> {
  const command = COMMANDS[given.asked.command ?? ""];
  return command ? command(given) : Promise.resolve(printUsageAndRefuse());
}

/** A project as its file says it. Git runs inside the repository, so its path must not depend on where boros was started. */
function projectFrom(file: string): ProjectConfig {
  const written = ProjectConfigSchema.parse(readJson(file));
  return { ...written, repository: resolve(written.repository) };
}

async function main(): Promise<number> {
  const asked = invocation();
  if (asked.command === "token") return mint(asked);
  if (asked.command === "service") return service(asked.argument, asked, thisMachine());
  // A look comes before any project is read: a project file that is wrong is the first thing it has to say.
  if (asked.command === "doctor") return doctor(asked, say);
  const [project, ...others] = asked.projectFiles.map(projectFrom);
  // A restore runs before there is a database to open.
  if (asked.command === "restore") {
    if (!project || !asked.argument) return printUsageAndRefuse();
    return told(await restore(resolve(asked.argument), asked.dataDir, [project, ...others]));
  }
  // Only the API speaks of more than one project: every other command is about the one it is given.
  if (!asked.command || !project || (others.length > 0 && asked.command !== "serve"))
    return printUsageAndRefuse();
  // Like a restore, init runs before there is a database to open.
  if (asked.command === "init") return initiate(project, say);
  const opening = new Opening(asked.command, asked.dataDir, () =>
    compose({
      dataDir: asked.dataDir,
      project,
      others,
      settings: loadSettings(asked.dataDir, asked.policyFile),
      listen: asked.listen,
    }),
  );
  try {
    return await carryOut({ asked, project, others, opening });
  } finally {
    // unobservable: fence: the process ends right after, and Node then closes the database itself; it is closed here so that a store that is not a file is left in order too.
    await opening.close();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`boros: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = EXIT_FAILED;
}

import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type Application,
  type CommandResult,
  type ProjectConfig,
  ProjectConfigSchema,
  type Steering,
} from "@boros/application";
import { CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { backup, type Rehearsal, rehearse, restore } from "./backup.ts";
import { overview, RequestSchema, report, reportLines, submit, tell, work } from "./commands.ts";
import { CLOCK, compose } from "./compose.ts";
import {
  ACCESS_FILE,
  DATABASE_VARIABLE,
  DEFAULT_DATA_DIR,
  DEFAULT_SUMMARY_DAYS,
  EXIT_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  MAX_TOKEN_DAYS,
  USAGE,
} from "./constants.ts";
import { eventsOfStream, historyLines } from "./history.ts";
import { quotaLines } from "./quota.ts";
import { addToken, DEFAULT_LISTEN, loadAccess, serve } from "./serve.ts";
import { service, thisMachine } from "./service.ts";
import { loadSettings } from "./settings.ts";
import { stopAll } from "./stop.ts";
import { summary, summaryLines } from "./summary.ts";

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
  /** A number of days: how far back a report looks, or for how long a token works. */
  readonly days: number | undefined;
  readonly json: boolean;
  /** The file that says who may call the API. */
  readonly accessFile: string;
  readonly listen: string;
  /** What a new token is for: whose it is, and what it may do. */
  readonly token: {
    readonly name: string | undefined;
    readonly organization: string | undefined;
    readonly kind: string;
    readonly grants: readonly string[];
  };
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
      access: { type: "string" },
      listen: { type: "string" },
      name: { type: "string" },
      organization: { type: "string" },
      kind: { type: "string" },
      grant: { type: "string", multiple: true },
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
    days: values.days === undefined ? undefined : Number(values.days),
    json: values.json,
    accessFile: values.access ?? join(dataDir, ACCESS_FILE),
    listen: values.listen ?? DEFAULT_LISTEN,
    token: {
      name: values.name,
      organization: values.organization,
      kind: values.kind ?? "person",
      grants: values.grant ?? [],
    },
  };
}

/** Serves the API until the process is told to end, by a signal. */
async function serveUntilTold(asked: Invocation, app: Application): Promise<number> {
  const serving = await serve(app, asked.dataDir, loadAccess(asked.accessFile), asked.listen);
  say(`listening on ${serving.url}`);
  await new Promise<void>((resolve) => {
    process.once("SIGTERM", resolve);
    process.once("SIGINT", resolve);
  });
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

/** Makes a token. It needs no project: a token belongs to an organization. */
function mint(asked: Invocation): number {
  const { name, organization, kind, grants } = asked.token;
  if (!name || !organization || grants.length === 0) return EXIT_USAGE;
  if (asked.days !== undefined && !Number.isInteger(asked.days)) return EXIT_USAGE;
  if (asked.days !== undefined && asked.days <= 0) return EXIT_USAGE;
  if (asked.days !== undefined && asked.days > MAX_TOKEN_DAYS) return EXIT_USAGE;
  mkdirSync(asked.dataDir, { recursive: true });
  const token = addToken(asked.accessFile, { name, organization, kind, grants, days: asked.days }, CLOCK);
  say(token);
  return EXIT_OK;
}

type Asked = { readonly asked: Invocation; readonly app: Application; readonly project: ProjectConfig };

/** Says what came of an order to a stream, and why not when the rules of the stream refused it. */
function sayResult(stream: string, result: CommandResult): number {
  const why =
    result.kind === "rejected"
      ? `: ${result.rejection.reason}, the stream is ${result.rejection.status}`
      : "";
  say(`${stream}  ${result.kind}${why}`);
  return result.kind === "accepted" || result.kind === "duplicate" ? EXIT_OK : EXIT_FAILED;
}

/** Takes an order of the command line to the stream it names. */
async function order({ asked, app, project }: Asked, command: Steering): Promise<number> {
  const stream = StreamIdSchema.safeParse(asked.argument);
  if (!stream.success) return EXIT_USAGE;
  return sayResult(stream.data, await tell(app, project, stream.data, command));
}

async function sayOverview(app: Application): Promise<number> {
  for (const line of await overview(app)) say(line);
  return EXIT_OK;
}

/** What each command of the command line does. A command that needs a file answers a usage error without it. */
const COMMANDS: Readonly<Record<string, (asked: Asked) => Promise<number>>> = {
  async submit({ asked, app, project }) {
    if (!asked.argument) return EXIT_USAGE;
    const { stream, result } = await submit(app, project, RequestSchema.parse(readJson(asked.argument)));
    return sayResult(stream, result);
  },
  cancel: (given) =>
    order(given, { type: "CancelStream", ...(given.asked.why ? { why: given.asked.why } : {}) }),
  resume: (given) => order(given, { type: "ResumeStream" }),
  authorize(given) {
    const { commit } = given.asked;
    if (commit === undefined) return order(given, { type: "AuthorizeStream" });
    const head = CommitIdSchema.safeParse(commit);
    if (!head.success) return Promise.resolve(EXIT_USAGE);
    return order(given, { type: "AuthorizeStream", head: head.data });
  },
  async run({ asked, app }) {
    await work(app, asked.dataDir, asked.wait);
    return sayOverview(app);
  },
  status: ({ app }) => sayOverview(app),
  async stop({ asked }) {
    const { worker, jobs } = await stopAll(asked.dataDir);
    say(`stopped ${jobs} under way${worker ? ", and the boros that was working" : ""}`);
    return EXIT_OK;
  },
  async quota({ app }) {
    for (const line of await quotaLines(app.policy.routes.implement.runtime)) say(line);
    return EXIT_OK;
  },
  serve: ({ asked, app }) => serveUntilTold(asked, app),
  async report({ asked, app, project }) {
    if (asked.days !== undefined && !(asked.days > 0)) return EXIT_USAGE;
    const found = await report(app, project, asked.days);
    for (const line of asked.json ? [JSON.stringify(found)] : reportLines(found)) say(line);
    return EXIT_OK;
  },
  async summary({ asked, app, project }) {
    const days = asked.days ?? DEFAULT_SUMMARY_DAYS;
    if (!(days > 0)) return EXIT_USAGE;
    const found = await summary(app, project, days);
    for (const line of asked.json ? [JSON.stringify(found)] : summaryLines(found)) say(line);
    return EXIT_OK;
  },
  async history({ asked, app, project }) {
    const stream = StreamIdSchema.safeParse(asked.argument);
    if (!stream.success) return EXIT_USAGE;
    const found = await eventsOfStream(app, project, stream.data);
    if (!found) {
      process.stderr.write(`boros: no stream ${stream.data} in project ${project.id}\n`);
      return EXIT_FAILED;
    }
    for (const line of historyLines(found)) say(line);
    return EXIT_OK;
  },
  async backup({ asked, project }) {
    if (!asked.argument) return EXIT_USAGE;
    const made = await backup(asked.dataDir, [project], resolve(asked.argument));
    say(`backed up ${made.streams} streams and ${made.events} events to ${resolve(asked.argument)}`);
    return EXIT_OK;
  },
  async rehearse({ asked, project }) {
    if (!asked.argument) return EXIT_USAGE;
    return told(await rehearse(resolve(asked.argument), { [project.id]: project.trunk }));
  },
};

function carryOut(asked: Invocation, app: Application, project: ProjectConfig): Promise<number> {
  const command = COMMANDS[asked.command ?? ""];
  return command ? command({ asked, app, project }) : Promise.resolve(EXIT_USAGE);
}

/** A project as its file says it. Git runs inside the repository, so its path must not depend on where boros was started. */
function projectFrom(file: string): ProjectConfig {
  const written = ProjectConfigSchema.parse(readJson(file));
  return { ...written, repository: resolve(written.repository) };
}

async function main(): Promise<number> {
  const asked = invocation();
  if (asked.command === "token") return mint(asked);
  if (asked.command === "service") {
    return service(asked.argument, asked, thisMachine());
  }
  const [project, ...others] = asked.projectFiles.map(projectFrom);
  // A restore runs before there is a database to open.
  if (asked.command === "restore") {
    if (!project || !asked.argument) return EXIT_USAGE;
    return told(await restore(resolve(asked.argument), asked.dataDir, [project, ...others]));
  }
  // Only the API speaks of more than one project: every other command is about the one it is given.
  if (!asked.command || !project || (others.length > 0 && asked.command !== "serve")) return EXIT_USAGE;
  const settings = loadSettings(asked.dataDir, asked.policyFile);
  const database = process.env[DATABASE_VARIABLE];
  const where = database === undefined || database === "" ? {} : { database };
  const app = compose({ dataDir: asked.dataDir, project, others, settings, ...where });
  try {
    return await carryOut(asked, app, project);
  } finally {
    await app.store.close();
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

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  Application,
  Clock,
  ProjectConfig,
  quotasOf,
  reportOn,
  Steering,
  streamOf,
  summaryOver,
  tellWhatIssuesCameTo,
  WorkStore,
} from "@boros/application";
import type { backup, Rehearsal, rehearse, restore } from "../backups/backup.ts";
import { DEFAULT_SUMMARY_DAYS, EXIT_FAILED, EXIT_OK, MAX_TOKEN_DAYS } from "../constants.ts";
import { historyLines } from "../history/history.ts";
import type { makeDataFolder } from "../installation/folders.ts";
import type { loadSettings } from "../installation/settings.ts";
import type { stopAll, waitForSignalToStop } from "../installation/stop.ts";
import { listLinesOfIssueFound, listLinesOfIssuesFound } from "../reports/issues-found.ts";
import { quotaLines } from "../reports/quota.ts";
import { summaryLines } from "../reports/summary.ts";
import { addressOf, type addToken, type loadAccess, type serve, USUAL_PACES } from "../service/serve.ts";
import type { service, thisMachine } from "../service/service.ts";
import type { commitOf } from "../updates/commit.ts";
import type { putRuntimeBack } from "../updates/put-back.ts";
import { recordActByHandIn } from "./acts-by-hand.ts";
import {
  type overview,
  RequestSchema,
  reportLines,
  type submit,
  type tell,
  type workUntilToldToStop,
} from "./commands.ts";
import type { compose, listTroublesKeptIn, withPartsOfServing } from "./compose.ts";
import type { doctor } from "./doctor.ts";
import type { chooseTrunkFollowedWhileServing } from "./followed-project.ts";
import {
  answerUnreadableValue,
  commitGiven,
  issueNumberGiven,
  printUsageAndRefuse,
  refuseWithSentence,
  streamGiven,
} from "./given.ts";
import {
  type CommandThatAnswersForTrial,
  carriedOutWhileVersionIsHeld,
  refusedWhileVersionIsHeld,
} from "./held-command.ts";
import type { initiate } from "./init.ts";
import type { Opening } from "./installed.ts";
import { type sayKeptCommit, sayResult } from "./orders.ts";
import { overReportDays } from "./report-days.ts";
import type { listLinesOfProjectStatus } from "./status.ts";

export type Invocation = {
  readonly command: string | undefined;
  readonly argument: string | undefined;
  readonly dataDir: string;
  readonly projectFiles: readonly string[];
  readonly policyFile: string | undefined;
  readonly wait: boolean;
  readonly why: string | undefined;
  readonly commit: string | undefined;
  readonly days: string | undefined;
  readonly json: boolean;
  readonly rehearse: boolean | undefined;
  readonly accessFile: string;
  readonly listen: string;
  readonly tokenName: string | undefined;
};

export type PartsOfCommandLine = {
  readonly addToken: typeof addToken;
  readonly backup: typeof backup;
  readonly chooseTrunkFollowedWhileServing: typeof chooseTrunkFollowedWhileServing;
  readonly clock: Clock;
  readonly commitOf: typeof commitOf;
  readonly compose: typeof compose;
  readonly doctor: typeof doctor;
  readonly initiate: typeof initiate;
  readonly listTroublesKeptIn: typeof listTroublesKeptIn;
  readonly loadAccess: typeof loadAccess;
  readonly loadSettings: typeof loadSettings;
  readonly makeDataFolder: typeof makeDataFolder;
  readonly openStoreIn: (dataDir: string) => WorkStore;
  readonly overview: typeof overview;
  readonly putRuntimeBack: typeof putRuntimeBack;
  readonly quotasOf: typeof quotasOf;
  readonly rehearse: typeof rehearse;
  readonly reportOn: typeof reportOn;
  readonly restore: typeof restore;
  readonly sayKeptCommit: typeof sayKeptCommit;
  readonly serve: typeof serve;
  readonly service: typeof service;
  readonly status: typeof listLinesOfProjectStatus;
  readonly stopAll: typeof stopAll;
  readonly streamOf: typeof streamOf;
  readonly submit: typeof submit;
  readonly summaryOver: typeof summaryOver;
  readonly tell: typeof tell;
  readonly tellWhatIssuesCameTo: typeof tellWhatIssuesCameTo;
  readonly thisMachine: typeof thisMachine;
  readonly waitForSignalToStop: typeof waitForSignalToStop;
  readonly withPartsOfServing: typeof withPartsOfServing;
  readonly workUntilToldToStop: typeof workUntilToldToStop;
};

type SayLine = (line: string) => void;

export type HandedToCommand = {
  readonly asked: Invocation;
  readonly parts: PartsOfCommandLine;
  readonly say: SayLine;
  readonly complain: SayLine;
};

export type HandedToCommandOfProject = HandedToCommand & {
  readonly project: ProjectConfig;
  readonly others: readonly ProjectConfig[];
  readonly opening: Opening<Application>;
};

export function parseJsonOfFile(path: string): unknown {
  return JSON.parse(readFileSync(path).toString());
}

function sayEachLine(say: SayLine, lines: readonly string[]): number {
  for (const line of lines) say(line);
  return EXIT_OK;
}

export function makeTokenForApi({ asked, parts, say }: HandedToCommand): number {
  const { tokenName: name, dataDir, accessFile } = asked;
  if (!name) return printUsageAndRefuse();
  const days = asked.days === undefined ? undefined : Number(asked.days);
  const areDaysWrong = days !== undefined && (!Number.isInteger(days) || days <= 0 || days > MAX_TOKEN_DAYS);
  if (areDaysWrong) {
    return refuseWithSentence(`--days takes a whole number of days, from 1 to ${MAX_TOKEN_DAYS}`);
  }
  parts.makeDataFolder(dataDir);
  say(parts.addToken(accessFile, { name, days }, parts.clock));
  return EXIT_OK;
}

function sayWhatRehearsalFound(say: SayLine, rehearsal: Rehearsal): number {
  const { problems, streams, events, merged } = rehearsal;
  for (const problem of problems) say(`problem: ${problem}`);
  if (problems.length > 0) return EXIT_FAILED;
  say(`the backup is good: ${streams} streams, ${events} events, ${merged} merged and found in the trunk`);
  return EXIT_OK;
}

export async function restoreBackupOfProjects(
  { asked, parts, say }: HandedToCommand,
  projects: readonly ProjectConfig[],
): Promise<number> {
  if (projects.length === 0 || !asked.argument) return printUsageAndRefuse();
  return sayWhatRehearsalFound(say, await parts.restore(resolve(asked.argument), asked.dataDir, projects));
}

async function giveOrderToStream(handed: HandedToCommandOfProject, order: Steering): Promise<number> {
  const { asked, project, opening, parts, say } = handed;
  const stream = streamGiven(asked.argument);
  if (stream.kind !== "read") return answerUnreadableValue(stream);
  const app = opening.open();
  const result = await parts.tell(app, project, stream.value, order);
  const code = sayResult(say, stream.value, result);
  await parts.sayKeptCommit(say, app, project, stream.value, result);
  return code;
}

async function serveUntilToldToStop(handed: HandedToCommandOfProject): Promise<number> {
  const { asked, project, others, opening, parts, say } = handed;
  const { dataDir, listen } = asked;
  addressOf(listen);
  const access = parts.loadAccess(asked.accessFile);
  const followedTrunk = parts.chooseTrunkFollowedWhileServing(asked, [project, ...others]);
  const app = parts.withPartsOfServing(opening.open(), dataDir, listen);
  const serving = await parts.serve(app, dataDir, access, listen, ...USUAL_PACES, followedTrunk);
  // why: a signal that nothing waits for ends the process at once, and a caller may send one as soon as it reads the line; held by "waits for the signal before it says where it listens"
  const toldToStop = parts.waitForSignalToStop();
  say(`listening on ${serving.url}`);
  await toldToStop;
  await serving.close();
  return EXIT_OK;
}

async function showWhatIssuesCameTo(handed: HandedToCommandOfProject): Promise<number> {
  const { asked, project, opening, parts, say, complain } = handed;
  const given = issueNumberGiven(asked.argument);
  if (given.kind === "refused") return answerUnreadableValue(given);
  const found = await parts.tellWhatIssuesCameTo(opening.open(), project);
  if (given.kind === "missing") {
    return sayEachLine(say, asked.json ? [JSON.stringify(found)] : listLinesOfIssuesFound(found));
  }
  const issue = found.issues.find(({ number }) => number === given.value);
  if (issue) return sayEachLine(say, asked.json ? [JSON.stringify(issue)] : listLinesOfIssueFound(issue));
  complain(
    `no answer to show for the issue #${given.value} of the project ${project.id}: boros issues lists the ones that have one`,
  );
  return EXIT_FAILED;
}

type CommandOfProject = CommandThatAnswersForTrial<HandedToCommandOfProject>;

const COMMANDS_OF_PROJECT: ReadonlyMap<string, CommandOfProject> = new Map(
  Object.entries<CommandOfProject>({
    submit: refusedWhileVersionIsHeld(async ({ asked, project, opening, parts, say }) => {
      if (!asked.argument) return printUsageAndRefuse();
      const request = RequestSchema.parse(parseJsonOfFile(asked.argument));
      const { stream, result } = await parts.submit(opening.open(), project, request);
      return sayResult(say, stream, result);
    }),
    cancel: refusedWhileVersionIsHeld((handed) => {
      const { why } = handed.asked;
      return giveOrderToStream(handed, { type: "CancelStream", ...(why ? { why } : {}) });
    }),
    resume: refusedWhileVersionIsHeld((handed) => giveOrderToStream(handed, { type: "ResumeStream" })),
    authorize: refusedWhileVersionIsHeld(async (handed) => {
      const { commit } = handed.asked;
      if (commit === undefined) return giveOrderToStream(handed, { type: "AuthorizeStream" });
      const head = commitGiven(commit);
      if (head.kind !== "read") return answerUnreadableValue(head);
      return giveOrderToStream(handed, { type: "AuthorizeStream", head: head.value });
    }),
    run: refusedWhileVersionIsHeld(async ({ asked, opening, parts, say }) => {
      await parts.workUntilToldToStop(opening.open(), asked.dataDir, asked.wait, parts.waitForSignalToStop());
      return sayEachLine(say, await parts.overview(opening.open()));
    }),
    status: carriedOutWhileVersionIsHeld(async ({ project, opening, parts, say }) => {
      return sayEachLine(say, await parts.status(opening.open(), project));
    }),
    stop: carriedOutWhileVersionIsHeld(async ({ asked, opening, parts, say, complain }) => {
      opening.check();
      const { worker, jobs } = await parts.stopAll(asked.dataDir);
      say(`stopped ${jobs} under way${worker ? ", and the boros that was working" : ""}`);
      if (!worker && jobs === 0) return EXIT_OK;
      const ended = { borosWasWorking: worker, runsAndGatesEnded: jobs };
      const stop = { kind: "stoppedByHand", ...ended, at: parts.clock.now() } as const;
      await recordActByHandIn(asked.dataDir, stop, { parts, complain });
      return EXIT_OK;
    }),
    "put-back": carriedOutWhileVersionIsHeld(({ asked, opening, parts, say }) =>
      parts.putRuntimeBack(opening.open(), asked, say),
    ),
    quota: carriedOutWhileVersionIsHeld(async ({ opening, parts, say }) => {
      return sayEachLine(say, quotaLines(await parts.quotasOf(opening.open())));
    }),
    serve: carriedOutWhileVersionIsHeld(serveUntilToldToStop),
    report: carriedOutWhileVersionIsHeld(({ asked, project, opening, parts, say }) =>
      overReportDays(asked.days, async (days) => {
        const found = await parts.reportOn(opening.open(), project, days);
        return sayEachLine(say, asked.json ? [JSON.stringify(found)] : reportLines(found));
      }),
    ),
    summary: carriedOutWhileVersionIsHeld(({ asked, project, opening, parts, say }) =>
      overReportDays(asked.days, async (days) => {
        const found = await parts.summaryOver(opening.open(), project, days ?? DEFAULT_SUMMARY_DAYS);
        return sayEachLine(say, asked.json ? [JSON.stringify(found)] : summaryLines(found));
      }),
    ),
    history: carriedOutWhileVersionIsHeld(async ({ asked, project, opening, parts, say, complain }) => {
      const stream = streamGiven(asked.argument);
      if (stream.kind !== "read") return answerUnreadableValue(stream);
      const found = await parts.streamOf(opening.open(), project, stream.value);
      if (found) return sayEachLine(say, historyLines(found.history));
      complain(`no stream ${stream.value} in project ${project.id}`);
      return EXIT_FAILED;
    }),
    issues: carriedOutWhileVersionIsHeld(showWhatIssuesCameTo),
    backup: carriedOutWhileVersionIsHeld(async ({ asked, project, opening, parts, say }) => {
      if (!asked.argument) return printUsageAndRefuse();
      opening.check();
      const folder = resolve(asked.argument);
      const { streams, events } = await parts.backup(asked.dataDir, [project], folder, parts.clock.now());
      say(`backed up ${streams} streams and ${events} events to ${folder}`);
      return EXIT_OK;
    }),
    rehearse: carriedOutWhileVersionIsHeld(async ({ asked, project, parts, say }) => {
      if (!asked.argument) return printUsageAndRefuse();
      const trunks = { [project.id]: project.trunk };
      return sayWhatRehearsalFound(say, await parts.rehearse(resolve(asked.argument), trunks));
    }),
    init: carriedOutWhileVersionIsHeld(({ project, parts, say }) => parts.initiate(project, say)),
  }),
);

export async function carryOutCommandOfProject(
  name: string,
  handed: HandedToCommandOfProject,
): Promise<number> {
  const command = COMMANDS_OF_PROJECT.get(name);
  return command ? await command.carryOutUnlessHeld(handed) : printUsageAndRefuse();
}

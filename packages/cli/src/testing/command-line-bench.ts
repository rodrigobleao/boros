import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Application,
  giveOrderToDrain,
  giveOrderToGoOn,
  giveOrderToPause,
  type ProjectConfig,
  ProjectConfigSchema,
} from "@boros/application";
import { type TestApplication, testApplication } from "@boros/application/testing";
import { InstantSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, vi } from "vitest";
import { carryOutCommandLine } from "../commands/command-line.ts";
import type { PartsOfCommandLine } from "../commands/command-table.ts";
import { type Settings, settingsFrom } from "../installation/settings.ts";

export const FIRST_LINE_OF_USAGE =
  "usage: boros <command> --project <project.json> [--data <folder>] [--policy <policy.yaml>]";

export const SHOP: ProjectConfig = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  trunk: "develop",
});

export const BLOG: ProjectConfig = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
});

export const TOLD_SETTINGS: Settings = settingsFrom({ disk: { floorGigabytes: 7 } });

export type Call = readonly [part: string, ...handed: unknown[]];

export type Done = {
  readonly code: number;
  readonly errorOutput: string;
  readonly errorOutputOfProcess: string;
};

export const ENDED_WELL: Done = { code: 0, errorOutput: "", errorOutputOfProcess: "" };

export const ENDED_BADLY: Done = { ...ENDED_WELL, code: 1 };

export function said(...lines: readonly string[]): Call[] {
  return lines.map((line) => ["output", `${line}\n`]);
}

export type CommandLineBench = {
  readonly folder: string;
  readonly dataDir: string;
  readonly shop: string;
  readonly blog: string;
  readonly app: TestApplication;
  readonly calls: Call[];
  readonly ofShop: readonly string[];
  write(name: string, content: unknown): string;
  startInItsOwnFolder(): string;
  makeDatabaseIn(dataDir: string): void;
  carryOut(words: readonly string[], answers?: Partial<PartsOfCommandLine>): Promise<Done>;
  callsAroundApplication(...inside: Call[]): Call[];
};

const GOOD_BACKUP = { streams: 3, events: 41, merged: 2, problems: [] };

function dullAnswers(app: Application): PartsOfCommandLine {
  return {
    addToken: () => "boros_token",
    backup: async () => ({
      boros: "0.5.0",
      madeAt: "2026-12-27T10:00:00.000Z",
      database: { file: "boros.db", sha256: "" },
      repositories: [],
      streams: 3,
      events: 41,
    }),
    chooseTrunkFollowedWhileServing: () => undefined,
    clock: { now: () => InstantSchema.parse(1_000) },
    commitOf: () => undefined,
    compose: () => app,
    doctor: async () => 0,
    giveOrderToDrain,
    giveOrderToGoOn,
    giveOrderToPause,
    initiate: async () => 0,
    listTroublesKeptIn: () => [],
    loadAccess: () => ({ tokens: [] }),
    loadSettings: () => TOLD_SETTINGS,
    makeDataFolder: () => undefined,
    overview: async () => [],
    putRuntimeBack: async () => 0,
    quotasOf: async () => [],
    rehearse: async () => GOOD_BACKUP,
    reportOn: () => Promise.reject(new Error("This test gives no report.")),
    restore: async () => GOOD_BACKUP,
    sayKeptCommit: async () => undefined,
    serve: () => Promise.reject(new Error("This test serves nothing.")),
    service: () => 0,
    status: async () => [],
    stopAll: async () => ({ worker: false, jobs: 0 }),
    streamOf: async () => undefined,
    submit: async () => ({ stream: StreamIdSchema.parse("books"), result: { kind: "accepted", events: [] } }),
    summaryOver: () => Promise.reject(new Error("This test gives no summary.")),
    tell: async () => ({ kind: "accepted", events: [] }),
    tellWhatIssuesCameTo: () => Promise.reject(new Error("This test reads no issues.")),
    thisMachine: () => ({
      platform: "a machine of a test",
      home: "/home",
      uid: 501,
      program: "/no-such-program",
      ps: "/no-such-program",
      execPath: "/no-such-program",
      path: undefined,
      say: () => undefined,
      complain: () => undefined,
      pause: () => undefined,
    }),
    waitForSignalToStop: async () => undefined,
    withPartsOfServing: (served) => served,
    workUntilToldToStop: async () => undefined,
  };
}

function recordCallsOfParts(calls: Call[], parts: PartsOfCommandLine): PartsOfCommandLine {
  const recorded =
    <Handed extends unknown[], Answer>(part: string, answer: (...handed: Handed) => Answer) =>
    (...handed: Handed): Answer => {
      calls.push([part, ...handed]);
      return answer(...handed);
    };
  return {
    addToken: recorded("addToken", parts.addToken),
    backup: recorded("backup", parts.backup),
    chooseTrunkFollowedWhileServing: recorded(
      "chooseTrunkFollowedWhileServing",
      parts.chooseTrunkFollowedWhileServing,
    ),
    clock: parts.clock,
    commitOf: parts.commitOf,
    compose: recorded("compose", parts.compose),
    doctor: recorded("doctor", parts.doctor),
    giveOrderToDrain: recorded("giveOrderToDrain", parts.giveOrderToDrain),
    giveOrderToGoOn: recorded("giveOrderToGoOn", parts.giveOrderToGoOn),
    giveOrderToPause: recorded("giveOrderToPause", parts.giveOrderToPause),
    initiate: recorded("initiate", parts.initiate),
    listTroublesKeptIn: recorded("listTroublesKeptIn", parts.listTroublesKeptIn),
    loadAccess: recorded("loadAccess", parts.loadAccess),
    loadSettings: recorded("loadSettings", parts.loadSettings),
    makeDataFolder: recorded("makeDataFolder", parts.makeDataFolder),
    overview: recorded("overview", parts.overview),
    putRuntimeBack: recorded("putRuntimeBack", parts.putRuntimeBack),
    quotasOf: recorded("quotasOf", parts.quotasOf),
    rehearse: recorded("rehearse", parts.rehearse),
    reportOn: recorded("reportOn", parts.reportOn),
    restore: recorded("restore", parts.restore),
    sayKeptCommit: recorded("sayKeptCommit", parts.sayKeptCommit),
    serve: recorded("serve", parts.serve),
    service: recorded("service", parts.service),
    status: recorded("status", parts.status),
    stopAll: recorded("stopAll", parts.stopAll),
    streamOf: recorded("streamOf", parts.streamOf),
    submit: recorded("submit", parts.submit),
    summaryOver: recorded("summaryOver", parts.summaryOver),
    tell: recorded("tell", parts.tell),
    tellWhatIssuesCameTo: recorded("tellWhatIssuesCameTo", parts.tellWhatIssuesCameTo),
    thisMachine: recorded("thisMachine", parts.thisMachine),
    waitForSignalToStop: recorded("waitForSignalToStop", parts.waitForSignalToStop),
    withPartsOfServing: recorded("withPartsOfServing", parts.withPartsOfServing),
    workUntilToldToStop: recorded("workUntilToldToStop", parts.workUntilToldToStop),
  };
}

function makeBench(folder: string): CommandLineBench {
  const calls: Call[] = [];
  const app = testApplication({});
  vi.spyOn(app.store, "close").mockImplementation(() => {
    calls.push(["store.close"]);
  });
  const dataDir = join(folder, "data");
  const write = (name: string, content: unknown): string => {
    const path = join(folder, name);
    writeFileSync(path, JSON.stringify(content));
    return path;
  };
  const makeDatabaseIn = (dataDirOfDatabase: string): void => {
    mkdirSync(dataDirOfDatabase, { recursive: true });
    writeFileSync(join(dataDirOfDatabase, "boros.db"), "");
  };
  makeDatabaseIn(dataDir);
  const shop = write("shop.json", SHOP);
  const blog = write("blog.json", BLOG);
  return {
    folder,
    dataDir,
    shop,
    blog,
    app,
    calls,
    ofShop: ["--project", shop, "--data", dataDir],
    write,
    startInItsOwnFolder: () => {
      process.chdir(folder);
      return process.cwd();
    },
    makeDatabaseIn,
    async carryOut(words, answers = {}) {
      const written = { errorOutput: "", errorOutputOfProcess: "" };
      const watched = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
        written.errorOutputOfProcess += String(chunk);
        return true;
      });
      const outputs = {
        writeOutput: (text: string) => {
          calls.push(["output", text]);
        },
        writeErrorOutput: (text: string) => {
          written.errorOutput += text;
        },
      };
      try {
        const parts = recordCallsOfParts(calls, { ...dullAnswers(app), ...answers });
        const code = await carryOutCommandLine(words, outputs, parts);
        return { code, ...written };
      } finally {
        watched.mockRestore();
      }
    },
    callsAroundApplication: (...inside) => [
      ["loadSettings", dataDir, undefined],
      ["compose", { dataDir, project: SHOP, others: [], settings: TOLD_SETTINGS, listen: "127.0.0.1:8787" }],
      ...inside,
      ["store.close"],
    ],
  };
}

export function useCommandLineBench(): () => CommandLineBench {
  const startedIn = process.cwd();
  let bench: CommandLineBench | undefined;
  beforeEach(() => {
    bench = makeBench(mkdtempSync(join(tmpdir(), "boros-command-line-")));
  });
  afterEach(() => {
    process.chdir(startedIn);
    if (bench !== undefined) rmSync(bench.folder, { recursive: true, force: true });
    bench = undefined;
  });
  return () => {
    if (bench === undefined) throw new Error("The bench of the command line is used outside of a test.");
    return bench;
  };
}

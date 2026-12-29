import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type OpenTrouble, subjectThatEnded, subjectThatMayWorkAgain } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { DATABASE_FILE, MAX_STATUS_DETAIL_CHARS } from "../../constants.ts";
import { SERVICE_LABEL } from "../../service/service.ts";
import { propertyList } from "../../service/service-plist.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { listTroublesKeptIn } from "../compose.ts";
import { sayTroublesOfInstalledService } from "../service-troubles.ts";

const bench = serviceBench();

const since = InstantSchema.parse(1_700_000_000_000);
const LOST = { ...subjectThatEnded("the effect effect-1"), words: "The notice was lost.", since };
const EXPIRED = {
  ...subjectThatMayWorkAgain("what is asked of the project shop"),
  words: "The secret has expired.",
  since: InstantSchema.parse(since + 60_000),
};

function installServiceOf(dataDir: string): void {
  mkdirSync(dirname(bench.agent()), { recursive: true });
  const list = propertyList({
    label: SERVICE_LABEL,
    arguments: ["/opt/node/bin/node", "boros.mjs", "serve", "--data", dataDir],
    path: "/usr/bin:/bin",
    workingDirectory: bench.folder,
    logFile: join(bench.folder, "service.log"),
  });
  writeFileSync(bench.agent(), list);
}

function writeTableOfAnotherShape(path: string): void {
  const database = new DatabaseSync(path);
  database.exec("create table open_troubles (id text)");
  database.close();
}

function sayTroubles(kept: readonly OpenTrouble[], platform = "darwin") {
  const asked: string[] = [];
  sayTroublesOfInstalledService(bench.machine({}, platform), (dataDir) => {
    asked.push(dataDir);
    return kept;
  });
  return { asked, said: bench.said };
}

describe("the troubles that are open, under what the service status says", () => {
  it("are asked of the data folder that the service works in, and nothing is said when there is none", () => {
    installServiceOf("work");
    expect(sayTroubles([])).toEqual({ asked: [join(bench.folder, "work")], said: [] });
  });

  it("are the section of the status, with one", () => {
    installServiceOf("work");
    expect(sayTroubles([EXPIRED]).said).toEqual([
      "open troubles, the oldest first:",
      "  since 2023-11-14T22:14:20.000Z: The secret has expired.",
    ]);
  });

  it("are listed in the order they are kept, with more than one, a stopped queue among them", () => {
    installServiceOf("work");
    const queue = {
      ...subjectThatMayWorkAgain("the queue of the project shop"),
      words: "It stopped.",
      since,
    };
    expect(sayTroubles([LOST, queue, EXPIRED]).said).toEqual([
      "open troubles, the oldest first:",
      "  since 2023-11-14T22:13:20.000Z: The notice was lost.",
      "  since 2023-11-14T22:13:20.000Z: It stopped.",
      "  since 2023-11-14T22:14:20.000Z: The secret has expired.",
    ]);
  });

  it("have what commands a terminal taken out before they are cut to the length of a detail", () => {
    installServiceOf("work");
    const words = `\u001b[31m${"w".repeat(MAX_STATUS_DETAIL_CHARS)}\u001b[0m`;
    expect(sayTroubles([{ ...EXPIRED, words }]).said.at(-1)).toBe(
      `  since 2023-11-14T22:14:20.000Z: ${"w".repeat(MAX_STATUS_DETAIL_CHARS)}`,
    );
  });

  it.each<[string, (path: string) => void]>([
    ["is damaged", (path) => writeFileSync(path, "this is no database, whatever its name says\n")],
    ["keeps them in a table of another shape", writeTableOfAnotherShape],
  ])("are said to be unread, and fail nothing, when the database %s", (_what, writeDatabase) => {
    installServiceOf("work");
    const dataDir = join(bench.folder, "work");
    mkdirSync(dataDir);
    writeDatabase(join(dataDir, DATABASE_FILE));

    sayTroublesOfInstalledService(bench.machine(), listTroublesKeptIn);

    expect(bench.said).toEqual([]);
    const opening = `boros: the open troubles in ${dataDir} could not be read. `;
    expect(bench.complained.map((words) => words.slice(0, opening.length))).toEqual([opening]);
  });

  it("are asked of no folder where no service is installed, nor on a system that is not macOS", () => {
    expect(sayTroubles([EXPIRED])).toEqual({ asked: [], said: [] });
    installServiceOf("work");
    expect(sayTroubles([EXPIRED], "linux")).toEqual({ asked: [], said: [] });
  });
});

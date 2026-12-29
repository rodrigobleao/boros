import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { subjectThatMayWorkAgain } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type CommandLineBench, ENDED_WELL, useCommandLineBench } from "../../testing/command-line-bench.ts";

const benchOfTest = useCommandLineBench();

describe("boros service, where the service is installed", () => {
  function machineWithServiceOf(bench: CommandLineBench, list: string) {
    const lines: string[] = [];
    const complaints: string[] = [];
    const agents = join(bench.folder, "Library", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "dev.boros.serve.plist"), list);
    const machine = {
      platform: "darwin",
      home: bench.folder,
      uid: 501,
      program: "/no-such-program",
      ps: "/no-such-program",
      execPath: "/no-such-program",
      path: undefined,
      say: (line: string) => lines.push(line),
      complain: (line: string) => complaints.push(line),
      pause: () => undefined,
    };
    return { machine, lines, complaints };
  }

  const giveTroubleOfDisk = () => [
    {
      ...subjectThatMayWorkAgain("the disk"),
      words: "The disk is short.",
      since: InstantSchema.parse(1_000),
    },
  ];

  async function carryOutServiceCommand(action: string, listTroublesKeptIn = giveTroubleOfDisk, code = 0) {
    const bench = benchOfTest();
    const { machine, lines, complaints } = machineWithServiceOf(
      bench,
      "<string>--data</string><string>/work</string>",
    );
    const done = await bench.carryOut(["service", action, "--data", bench.dataDir], {
      thisMachine: () => machine,
      service: (_action, _settings, { say }) => {
        say("how the service is");
        return code;
      },
      listTroublesKeptIn,
    });
    return { done, lines, complaints, asked: bench.calls.filter(([part]) => part === "listTroublesKeptIn") };
  }

  it("says after its status the troubles that are open in the data folder it works in, not in the one named", async () => {
    expect(await carryOutServiceCommand("status")).toEqual({
      done: ENDED_WELL,
      lines: [
        "how the service is",
        "open troubles, the oldest first:",
        "  since 1970-01-01T00:00:01.000Z: The disk is short.",
      ],
      complaints: [],
      asked: [["listTroublesKeptIn", "/work"]],
    });
  });

  it.each(["install", "remove"])("says nothing of them on %s", async (action) => {
    expect(await carryOutServiceCommand(action)).toEqual({
      done: ENDED_WELL,
      lines: ["how the service is"],
      complaints: [],
      asked: [],
    });
  });

  it.each([0, 1])(
    "ends its status with the code of the service, %i, when the troubles cannot be read",
    async (code) => {
      const failToRead = () => {
        throw new Error("The database is damaged.");
      };
      expect(await carryOutServiceCommand("status", failToRead, code)).toEqual({
        done: { ...ENDED_WELL, code },
        lines: ["how the service is"],
        complaints: ["boros: the open troubles in /work could not be read. The database is damaged."],
        asked: [["listTroublesKeptIn", "/work"]],
      });
    },
  );
});

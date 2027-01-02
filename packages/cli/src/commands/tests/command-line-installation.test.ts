import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BLOG,
  type CommandLineBench,
  ENDED_BADLY,
  ENDED_WELL,
  SHOP,
  said,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";

const benchOfTest = useCommandLineBench();

const GOOD = { streams: 3, events: 41, merged: 2, problems: [] };
const WITH_PROBLEMS = { ...GOOD, problems: ["books is not in the trunk", "tea cannot be read"] };
const SAID_OF_GOOD = "the backup is good: 3 streams, 41 events, 2 merged and found in the trunk";
const SAID_OF_PROBLEMS = ["problem: books is not in the trunk", "problem: tea cannot be read"];

const NOTHING_NAMED = {
  argument: undefined,
  wordsAfterCommand: [],
  all: false,
  dataDir: `${process.cwd()}/.boros`,
  projectFiles: [],
  policyFile: undefined,
  wait: false,
  why: undefined,
  commit: undefined,
  days: undefined,
  json: false,
  rehearse: undefined,
  accessFile: `${process.cwd()}/.boros/access.yaml`,
  listen: "127.0.0.1:8787",
  tokenName: undefined,
};

const wordsOfEveryOption = (bench: CommandLineBench) => [
  ...["--project", "missing.json", "--project", "gone.json", "--data", bench.dataDir],
  ...["--policy", "policy.yaml", "--wait", "--why", "Not now.", "--commit", "0123456", "--days", "7"],
  ...["--json", "--rehearse", "--access", "who.yaml", "--listen", "localhost:9000", "--name", "ana"],
];

const everyOptionNamed = (bench: CommandLineBench) => ({
  all: false,
  dataDir: bench.dataDir,
  projectFiles: ["missing.json", "gone.json"],
  policyFile: "policy.yaml",
  wait: true,
  why: "Not now.",
  commit: "0123456",
  days: "7",
  json: true,
  rehearse: true,
  accessFile: "who.yaml",
  listen: "localhost:9000",
  tokenName: "ana",
});

describe("boros doctor", () => {
  it("looks at the usual installation when nothing is named, says what it finds, and ends as the look does", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["doctor"], {
      doctor: async (_asked, say) => {
        say("WRONG  git");
        return 1;
      },
    });
    expect(done).toEqual(ENDED_BADLY);
    expect(bench.calls).toStrictEqual([
      ["doctor", { ...NOTHING_NAMED, command: "doctor" }, expect.any(Function)],
      ...said("WRONG  git"),
    ]);
  });

  it("is told every option, and comes before any project file is read, so that it can say which is wrong", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["doctor", ...wordsOfEveryOption(bench)]);
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual([
      [
        "doctor",
        { ...everyOptionNamed(bench), command: "doctor", argument: undefined, wordsAfterCommand: [] },
        expect.any(Function),
      ],
    ]);
  });
});

describe("boros service", () => {
  it("is told what to do, every option and the machine, and comes before any project file is read", async () => {
    const bench = benchOfTest();
    const machine = {
      platform: "darwin",
      home: "/home/ana",
      uid: 501,
      program: "/no-such-program",
      ps: "/no-such-program",
      execPath: "/no-such-program",
      path: undefined,
      say: () => undefined,
      complain: () => undefined,
      pause: () => undefined,
    };
    const done = await bench.carryOut(["service", "install", ...wordsOfEveryOption(bench)], {
      thisMachine: () => machine,
      service: () => 1,
    });
    expect(done).toEqual(ENDED_BADLY);
    expect(bench.calls).toStrictEqual([
      ["thisMachine"],
      [
        "service",
        "install",
        {
          ...everyOptionNamed(bench),
          command: "service",
          argument: "install",
          wordsAfterCommand: ["install"],
        },
        machine,
      ],
    ]);
  });

  it("is told of no project, no policy file, the usual folder and the usual address when nothing is named", async () => {
    const bench = benchOfTest();
    expect(await bench.carryOut(["service", "status"])).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual([
      ["thisMachine"],
      [
        "service",
        "status",
        { ...NOTHING_NAMED, command: "service", argument: "status", wordsAfterCommand: ["status"] },
        expect.objectContaining({ platform: "a machine of a test" }),
      ],
    ]);
  });
});

it.each(["doctor", "service"])("tells %s of the one project file that is named", async (command) => {
  const bench = benchOfTest();
  expect(await bench.carryOut([command, "--project", "shop.json"])).toEqual(ENDED_WELL);
  const handed = bench.calls.find(([part]) => part === command);
  expect(handed).toContainEqual({ ...NOTHING_NAMED, command, projectFiles: ["shop.json"] });
});

describe("boros put-back", () => {
  it("is told of the application and every option, says what it did, and ends as that does", async () => {
    const bench = benchOfTest();
    const wordsAfterProjects = wordsOfEveryOption(bench).slice(4);
    const done = await bench.carryOut(["put-back", "--project", bench.shop, ...wordsAfterProjects], {
      putRuntimeBack: async (_app, _given, say) => {
        say("commit 0123456789 runs from now on, in /runtime");
        return 1;
      },
    });
    expect(done).toEqual(ENDED_BADLY);
    const given = { ...everyOptionNamed(bench), projectFiles: [bench.shop] };
    expect(bench.calls).toStrictEqual([
      ["loadSettings", bench.dataDir, "policy.yaml"],
      ["compose", expect.objectContaining({ dataDir: bench.dataDir, project: SHOP })],
      [
        "putRuntimeBack",
        bench.app,
        { ...given, command: "put-back", argument: undefined, wordsAfterCommand: [] },
        expect.any(Function),
      ],
      ...said("commit 0123456789 runs from now on, in /runtime"),
      ["store.close"],
    ]);
  });
});

describe("boros token", () => {
  it("makes a token that works for ever, and shows it, before any project file is read", async () => {
    const bench = benchOfTest();
    const words = ["token", "--name", "ana", "--data", bench.dataDir, "--project", "missing.json"];
    expect(await bench.carryOut(words)).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual([
      ["makeDataFolder", bench.dataDir],
      [
        "addToken",
        join(bench.dataDir, "access.yaml"),
        { name: "ana", days: undefined },
        { now: expect.any(Function) },
      ],
      ...said("boros_token"),
    ]);
  });

  it.each([1, 36_500])(
    "makes a token that works for %i days, by the clock, in the file named",
    async (days) => {
      const bench = benchOfTest();
      const clock = { now: () => bench.app.clock.now() };
      const words = [
        "token",
        "--name",
        "ana",
        `--days=${days}`,
        "--access",
        "who.yaml",
        "--data",
        bench.dataDir,
      ];
      expect(await bench.carryOut(words, { clock })).toEqual(ENDED_WELL);
      expect(bench.calls).toStrictEqual([
        ["makeDataFolder", bench.dataDir],
        ["addToken", "who.yaml", { name: "ana", days }, clock],
        ...said("boros_token"),
      ]);
    },
  );

  it.each(["0", "-1", "36501", "1.5", "many"])("refuses %s days, and makes no token", async (days) => {
    const bench = benchOfTest();
    const words = ["token", "--name", "ana", `--days=${days}`, "--data", bench.dataDir];
    expect(await bench.carryOut(words)).toEqual({
      code: 2,
      errorOutput: "",
      errorOutputOfProcess: "boros: --days takes a whole number of days, from 1 to 36500\n",
    });
    expect(bench.calls).toEqual([]);
  });
});

describe("boros init", () => {
  it("makes the repository of the project before there is a database to open, and ends as that does", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["init", ...bench.ofShop], {
      initiate: async (_project, say) => {
        say("made the repository");
        return 1;
      },
    });
    expect(done).toEqual(ENDED_BADLY);
    expect(bench.calls).toStrictEqual([
      ["initiate", SHOP, expect.any(Function)],
      ...said("made the repository"),
    ]);
  });
});

describe("boros restore", () => {
  it("puts back every project before there is a database to open, and says that the backup is good", async () => {
    const bench = benchOfTest();
    const words = ["restore", "out", ...bench.ofShop, "--project", bench.blog];
    expect(await bench.carryOut(words)).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual([
      ["restore", `${process.cwd()}/out`, bench.dataDir, [SHOP, BLOG]],
      ...said(SAID_OF_GOOD),
    ]);
  });

  it("fails, and says each problem, when the backup has some", async () => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["restore", "/backups/old", ...bench.ofShop], {
      restore: async () => WITH_PROBLEMS,
    });
    expect(done).toEqual(ENDED_BADLY);
    expect(bench.calls).toStrictEqual([
      ["restore", "/backups/old", bench.dataDir, [SHOP]],
      ...said(...SAID_OF_PROBLEMS),
    ]);
  });
});

describe("boros rehearse", () => {
  it.each([
    ["ends well, and says what it holds, when it is good", GOOD, ENDED_WELL, [SAID_OF_GOOD]],
    ["fails, and says each problem, when it has some", WITH_PROBLEMS, ENDED_BADLY, SAID_OF_PROBLEMS],
  ])("reads the backup against the trunk of the project, and %s", async (_what, rehearsal, ended, lines) => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["rehearse", "out", ...bench.ofShop], {
      rehearse: async () => rehearsal,
    });
    expect(done).toEqual(ended);
    expect(bench.calls).toStrictEqual([
      ["rehearse", `${process.cwd()}/out`, { shop: "develop" }],
      ...said(...lines),
    ]);
  });
});

describe("boros backup", () => {
  it("copies the database and the project at the time of the clock, and says how much and where", async () => {
    const bench = benchOfTest();
    expect(await bench.carryOut(["backup", "out", ...bench.ofShop])).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual([
      ["backup", bench.dataDir, [SHOP], `${process.cwd()}/out`, 1_000],
      ...said(`backed up 3 streams and 41 events to ${process.cwd()}/out`),
    ]);
  });
});

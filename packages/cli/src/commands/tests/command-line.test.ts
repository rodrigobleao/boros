import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  BLOG,
  type Done,
  ENDED_WELL,
  FIRST_LINE_OF_USAGE,
  SHOP,
  said,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";

const benchOfTest = useCommandLineBench();

function expectUsage(done: Done, asked: string): void {
  expect(done, asked).toEqual({ code: 2, errorOutput: "", errorOutputOfProcess: expect.any(String) });
  expect(done.errorOutputOfProcess.split("\n")[0], asked).toBe(FIRST_LINE_OF_USAGE);
}

const COMMANDS_OF_ONE_PROJECT = [
  ["submit", "request.json"],
  ["cancel", "books"],
  ["resume", "books"],
  ["authorize", "books"],
  ["run"],
  ["status"],
  ["stop"],
  ["put-back"],
  ["quota"],
  ["report"],
  ["summary"],
  ["history", "books"],
  ["issues"],
  ["backup", "out"],
  ["rehearse", "out"],
  ["init"],
];

it("runs nothing when it is imported", async () => {
  vi.resetModules();
  const written = [process.stdout, process.stderr].map((stream) =>
    vi.spyOn(stream, "write").mockImplementation(() => true),
  );
  const wordsOfProcess = process.argv;
  process.argv = ["node", "boros", "frobnicate"];
  try {
    await import("../command-line.ts");
    for (const write of written) expect(write).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  } finally {
    process.argv = wordsOfProcess;
    vi.restoreAllMocks();
  }
});

it.each([
  ["no command and no project", []],
  ["a command that boros does not have and no project", ["frobnicate"]],
])("answers the usage to %s, and hands nothing to any part", async (_what, words) => {
  const bench = benchOfTest();
  expectUsage(await bench.carryOut([...words, "--data", bench.dataDir]), words.join(" "));
  expect(bench.calls).toEqual([]);
});

it.each([
  ["no command", []],
  ["a command that boros does not have", ["frobnicate"]],
  ["a word that every object has for a name", ["toString"]],
])("answers the usage to %s beside a project, and opens no installation", async (_what, words) => {
  const bench = benchOfTest();
  expectUsage(await bench.carryOut([...words, ...bench.ofShop]), words.join(" "));
  expect(bench.calls).toEqual([]);
});

it("answers the usage to every command of a project that is given none, and opens no installation", async () => {
  const bench = benchOfTest();
  for (const words of [...COMMANDS_OF_ONE_PROJECT, ["serve"], ["restore", "out"]]) {
    expectUsage(await bench.carryOut([...words, "--data", bench.dataDir]), words.join(" "));
  }
  expect(bench.calls).toEqual([]);
});

it("answers the usage to two projects for every command but serve, restore, doctor and service", async () => {
  const bench = benchOfTest();
  for (const words of COMMANDS_OF_ONE_PROJECT) {
    const done = await bench.carryOut([...words, ...bench.ofShop, "--project", bench.blog]);
    expectUsage(done, words.join(" "));
  }
  expect(bench.calls).toEqual([]);
});

it.each([
  ["submit"],
  ["cancel"],
  ["resume"],
  ["authorize"],
  ["authorize", "--commit", "0123456"],
  ["history"],
  ["backup"],
  ["rehearse"],
  ["restore"],
  ["token"],
  ["token", "--name", ""],
])(
  "answers the usage to %s without the file or the name it needs, and opens no installation",
  async (...words) => {
    const bench = benchOfTest();
    expectUsage(await bench.carryOut([...words, ...bench.ofShop]), words.join(" "));
    expect(bench.calls).toEqual([]);
  },
);

const NOT_A_STREAM =
  'boros: "not a stream" is not a stream id: a stream id is made of letters, digits, "-" and "_", begins with a letter or a digit, and has at most 64 characters\n';
const NOT_A_COMMIT =
  "boros: --commit takes the id of the commit, or a beginning of it of at least 7 characters of 0-9 and a-f\n";

const NOT_AN_ISSUE =
  'boros: "books" is not the number of an issue: issues takes a whole number, as in boros issues 12\n';

it.each([
  [NOT_A_STREAM, ["cancel", "not a stream"]],
  [NOT_A_STREAM, ["resume", "not a stream"]],
  [NOT_A_STREAM, ["authorize", "not a stream"]],
  [NOT_A_STREAM, ["history", "not a stream"]],
  [NOT_AN_ISSUE, ["issues", "books"]],
  [NOT_A_COMMIT, ["authorize", "books", "--commit", "012345"]],
  [NOT_A_COMMIT, ["authorize", "books", "--commit", ""]],
])("says %j alone, and opens no installation, to %j", async (sentence, words) => {
  const bench = benchOfTest();
  expect(await bench.carryOut([...words, ...bench.ofShop])).toEqual({
    code: 2,
    errorOutput: "",
    errorOutputOfProcess: sentence,
  });
  expect(bench.calls).toEqual([]);
});

it("says a word that it cannot read as an error, and hands nothing to any part", async () => {
  const bench = benchOfTest();
  const done = await bench.carryOut(["status", ...bench.ofShop, "--colour"]);
  expect(done).toEqual({ code: 1, errorOutput: expect.any(String), errorOutputOfProcess: "" });
  expect(done.errorOutput).toMatch(/^boros: .*--colour.*\n$/);
  expect(bench.calls).toEqual([]);
});

it("says an error of a part, with nothing on the output, and closes the application that was opened", async () => {
  const bench = benchOfTest();
  const done = await bench.carryOut(["status", ...bench.ofShop], {
    status: () => Promise.reject(new Error("The database is damaged.")),
  });
  expect(done).toEqual({
    code: 1,
    errorOutput: "boros: The database is damaged.\n",
    errorOutputOfProcess: "",
  });
  expect(bench.calls).toStrictEqual(bench.callsAroundApplication(["status", bench.app, SHOP]));
});

it("says something thrown that is not an Error as it is written", async () => {
  const bench = benchOfTest();
  const done = await bench.carryOut(["doctor"], { doctor: () => Promise.reject("no more room") });
  expect(done).toEqual({ code: 1, errorOutput: "boros: no more room\n", errorOutputOfProcess: "" });
});

it("closes the application that was opened when the command ends, after its last line", async () => {
  const bench = benchOfTest();
  const done = await bench.carryOut(["status", ...bench.ofShop], { status: async () => ["one line"] });
  expect(done).toEqual(ENDED_WELL);
  expect(bench.calls).toStrictEqual(
    bench.callsAroundApplication(["status", bench.app, SHOP], ...said("one line")),
  );
});

it("says an error of the settings, and makes no application of them", async () => {
  const bench = benchOfTest();
  const done = await bench.carryOut(["status", ...bench.ofShop, "--policy", "wrong.yaml"], {
    loadSettings: () => {
      throw new Error("The policy file is wrong.");
    },
  });
  expect(done).toEqual({
    code: 1,
    errorOutput: "boros: The policy file is wrong.\n",
    errorOutputOfProcess: "",
  });
  expect(bench.calls).toStrictEqual([["loadSettings", bench.dataDir, "wrong.yaml"]]);
});

it("refuses a command that only reads where there is no installation, on the error output it was given", async () => {
  const bench = benchOfTest();
  const nowhere = join(bench.folder, "nowhere");
  for (const words of [["status"], ["stop"], ["put-back"], ["backup", "out"], ["cancel", "books"]]) {
    const done = await bench.carryOut([...words, "--project", bench.shop, "--data", nowhere]);
    expect(done, words[0]).toEqual({
      code: 1,
      errorOutput: `boros: ${nowhere} holds no boros database; name the folder of the installation with --data <folder>\n`,
      errorOutputOfProcess: "",
    });
  }
  expect(bench.calls).toEqual([]);
});

it("says on the error output it was given that a new installation was started", async () => {
  const bench = benchOfTest();
  const fresh = join(bench.folder, "fresh");
  expect(await bench.carryOut(["run", "--project", bench.shop, "--data", fresh])).toEqual({
    code: 0,
    errorOutput: `boros: a new installation was started at ${fresh}\n`,
    errorOutputOfProcess: "",
  });
});

it("makes the path of the repository whole from the folder boros was started in", async () => {
  const bench = benchOfTest();
  const near = bench.write("near.json", { ...SHOP, repository: "repositories/shop.git" });
  await bench.carryOut(["status", "--project", near, "--data", bench.dataDir]);
  expect(bench.calls).toContainEqual([
    "status",
    bench.app,
    { ...SHOP, repository: `${process.cwd()}/repositories/shop.git` },
  ]);
});

it("reads a project file by the schema of a project, and says what is wrong of one that is not", async () => {
  const bench = benchOfTest();
  const wrong = bench.write("wrong.json", { ...BLOG, trunk: 7 });
  const done = await bench.carryOut(["status", "--project", wrong, "--data", bench.dataDir]);
  expect(done.code).toBe(1);
  expect(done.errorOutput).toMatch(/^boros: /);
  expect(done.errorOutput).toContain("trunk");
  expect(bench.calls).toEqual([]);
});

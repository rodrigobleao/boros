import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { endAll, type Limits, runTests } from "../tests.ts";

const copies: string[] = [];
afterAll(() => {
  for (const copy of copies) rmSync(copy, { recursive: true, force: true });
});

function makeCopyWithProgram(program: string, text: string): string {
  const copy = mkdtempSync(join(tmpdir(), "boros-counts-"));
  copies.push(copy);
  writeFileSync(join(copy, program), text);
  return copy;
}
afterEach(() => {
  vi.restoreAllMocks();
});

const LIMITS: Limits = { kind: "whole run", timeoutMs: 50_000, workers: 1 };

const RUNNER = { folder: "", program: "runner.mjs" };

function copyWithRunnerThatLeaves(leave: string): string {
  return makeCopyWithProgram(
    RUNNER.program,
    [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'const told = process.argv.find((word) => word.startsWith("--outputFile.json="));',
      'const counts = told.slice("--outputFile.json=".length);',
      leave,
      "process.exitCode = 1;",
    ].join("\n"),
  );
}

function failureWithCode(code: string): Error {
  return Object.assign(new Error(`kill failed with ${code}`), { code });
}

describe("the count that a runner leaves", () => {
  it("failed when it counts a test file that failed", async () => {
    const copy = copyWithRunnerThatLeaves(
      "writeFileSync(counts, JSON.stringify({ numFailedTestSuites: 1 }));",
    );

    expect((await runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).ending).toBe("failed");
  });

  it.each([
    ["counts none", "JSON.stringify({ numFailedTestSuites: 0 })"],
    ["counts something else", "JSON.stringify({ numFailedTests: 1 })"],
  ])("broke when it %s, since the runner ended badly with no test file that failed", async (_what, count) => {
    const copy = copyWithRunnerThatLeaves(`writeFileSync(counts, ${count});`);

    expect((await runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).ending).toBe("broke");
  });

  it("broke when the count was cut short, as one that is not there", async () => {
    const copy = copyWithRunnerThatLeaves('writeFileSync(counts, "{ \\"numFailedTes");');

    expect((await runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).ending).toBe("broke");
  });

  it("is a failure of the run when it is there and cannot be read, and is not taken for none", async () => {
    const copy = copyWithRunnerThatLeaves("mkdirSync(counts);");

    await expect(runTests(copy, ["a.test.ts"], LIMITS, RUNNER)).rejects.toThrow("EISDIR");
  });
});

const OF_CART = "packages/cart/src/";

function countedFile(path: string, more: Readonly<Record<string, unknown>> = {}) {
  return { name: path, status: "failed", message: "", assertionResults: [{ status: "failed" }], ...more };
}

function copyWithFilesCounted(testResults: unknown): string {
  const counted = JSON.stringify({ numFailedTestSuites: 1, testResults });
  return copyWithRunnerThatLeaves(
    `writeFileSync(counts, ${JSON.stringify(counted)}.replaceAll("<root>", import.meta.dirname));`,
  );
}

async function runWithFilesCounted(testResults: unknown, folder = "") {
  const copy = copyWithFilesCounted(testResults);
  mkdirSync(join(copy, folder), { recursive: true });
  return runTests(copy, ["a.test.ts"], LIMITS, { ...RUNNER, folder });
}

describe("the files that a run of tests names when it failed", () => {
  it.each([
    ["at the root", ""],
    ["in a folder below the root", "packages/cart"],
  ])(
    "are those counted as failed, from the root of the project, with a runner started %s",
    async (_where, folder) => {
      const run = await runWithFilesCounted(
        [
          countedFile(`<root>/${OF_CART}held.test.ts`),
          countedFile(`<root>/${OF_CART}passed.test.ts`, { status: "passed" }),
          countedFile(`<root>/${OF_CART}other.test.ts`),
        ],
        folder,
      );

      expect(run).toMatchObject({
        ending: "failed",
        failedFiles: [`${OF_CART}held.test.ts`, `${OF_CART}other.test.ts`],
      });
    },
  );

  it("names first the file that says what failed, before one that was cut short", async () => {
    const run = await runWithFilesCounted([
      countedFile("<root>/cut-short.test.ts", { assertionResults: [] }),
      countedFile("<root>/not-begun.test.ts", { assertionResults: [{ status: "pending" }] }),
      countedFile("<root>/noticed.test.ts"),
    ]);

    expect(run).toMatchObject({
      failedFiles: ["noticed.test.ts", "cut-short.test.ts", "not-begun.test.ts"],
    });
  });

  it("names a file that could not be loaded, which has a message and no test, before one that was cut short", async () => {
    const run = await runWithFilesCounted([
      countedFile("<root>/cut-short.test.ts", { assertionResults: [] }),
      countedFile("<root>/unloadable.test.ts", { message: "cannot be loaded", assertionResults: [] }),
    ]);

    expect(run).toMatchObject({ failedFiles: ["unloadable.test.ts", "cut-short.test.ts"] });
  });

  it("are named from the root also in a copy that is reached through a link", async () => {
    const copy = copyWithFilesCounted([countedFile("<root>/a.test.ts")]);
    const linked = join(copy, "link-to-the-copy");
    symlinkSync(copy, linked);

    expect(await runTests(linked, ["a.test.ts"], LIMITS, RUNNER)).toMatchObject({
      failedFiles: ["a.test.ts"],
    });
  });

  it("are the readable ones, when another cannot be read or is not in the copy", async () => {
    const run = await runWithFilesCounted([
      null,
      countedFile("<root>/nameless.test.ts", { name: 7 }),
      countedFile("/somewhere/else.test.ts"),
      countedFile("<root>/a.test.ts"),
    ]);

    expect(run).toMatchObject({ ending: "failed", failedFiles: ["a.test.ts"] });
  });

  it.each([
    ["no list of files", undefined],
    ["a list that is none", "a.test.ts"],
    ["an empty list", []],
  ])("are none when the counts hold %s, and the run failed all the same", async (_what, testResults) => {
    expect(await runWithFilesCounted(testResults)).toMatchObject({ ending: "failed", failedFiles: [] });
  });
});

describe("ending the runs under way", () => {
  it("leaves alone a run that is gone, and lets any other failure to end one go up", async () => {
    const copy = makeCopyWithProgram(RUNNER.program, "setInterval(() => {}, 1000);\n");
    const run = runTests(copy, ["a.test.ts"], LIMITS, RUNNER);

    vi.spyOn(process, "kill").mockImplementationOnce(() => {
      throw failureWithCode("ESRCH");
    });
    expect(endAll()).toBe(1);
    vi.spyOn(process, "kill").mockImplementationOnce(() => {
      throw failureWithCode("EPERM");
    });
    expect(() => endAll()).toThrow("kill failed with EPERM");
    vi.restoreAllMocks();
    expect(endAll()).toBe(1);
    expect((await run).ending).toBe("broke");
  });
});

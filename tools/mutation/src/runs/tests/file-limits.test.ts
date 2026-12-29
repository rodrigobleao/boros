import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { HERE, makeBare, writeIn } from "../../testing/shop.ts";
import { type Limits, runTests } from "../tests.ts";

const TIME_OF_A_TEST_MS = 60_000;
const LONGER_THAN_A_TEST_MS = 10 * TIME_OF_A_TEST_MS;

vi.setConfig({ testTimeout: TIME_OF_A_TEST_MS });

const folder = mkdtempSync(join(tmpdir(), "boros-file-limits-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let copies = 0;

function nameNewCopy(): string {
  return join(folder, `copy-${++copies}`);
}

function limitsOfFiles(timeoutMsOfFile: Readonly<Record<string, number>>, workers = 1): Limits {
  return {
    kind: "each file",
    timeoutMsOfFile: new Map(Object.entries(timeoutMsOfFile)),
    quietMs: LONGER_THAN_A_TEST_MS,
    workers,
  };
}

function testFile(name: string): string {
  return `packages/shop/src/${name}.test.ts`;
}

function withVitest(body: string): string {
  return `import { expect, it } from "vitest";\n${body}\n`;
}

const NewsSchema = z.object({ event: z.string(), file: z.string() });

function newsLeftIn(copy: string): string[] {
  const lines = readFileSync(join(copy, ".boros-mutation-file-news.jsonl"), "utf8").trimEnd().split("\n");
  return lines.map((line) => {
    const { event, file } = NewsSchema.parse(JSON.parse(line));
    return `${event} ${file}`;
  });
}

const PASSES = withVitest('it("passes", () => {});');

describe("a run of several test files where one hangs", () => {
  it.each([
    ["inside a test", 'it("never ends", () => { for (;;) {} });'],
    ["at the top of the file", 'for (;;) {}\nit("is never reached", () => {});'],
  ])("is ended by the limit of that file when it hangs %s", async (_where, body) => {
    const copy = nameNewCopy();
    const [hangs, ...others] = ["hangs", "one", "two", "three"].map(testFile);
    makeBare(copy, {
      [String(hangs)]: withVitest(body),
      ...Object.fromEntries(others.map((file) => [file, PASSES])),
    });
    const limits = limitsOfFiles(
      {
        [String(hangs)]: 2_000,
        ...Object.fromEntries(others.map((file) => [file, LONGER_THAN_A_TEST_MS])),
      },
      2,
    );
    expect((await runTests(copy, [String(hangs), ...others], limits)).ending).toBe("timed out");
  });

  it("is ended by it also in a copy that is reached through a link, as the folder of what is temporary may be", async () => {
    const copy = nameNewCopy();
    const linked = nameNewCopy();
    makeBare(copy, { [testFile("hangs")]: withVitest('it("never ends", () => { for (;;) {} });') });
    symlinkSync(copy, linked);
    const run = await runTests(linked, [testFile("hangs")], limitsOfFiles({ [testFile("hangs")]: 2_000 }));
    expect(run.ending).toBe("timed out");
  });
});

describe("a run where a slower file goes on after others ended", () => {
  const SHORT_LIMIT_MS = 3_000;
  const SLOW = withVitest(`const began = performance.now();
while (performance.now() - began <= ${SHORT_LIMIT_MS + 500});
it("passes once the file is past the limit of the others", () => {});`);

  it("is not ended by the limit of a file that passed or was skipped whole", async () => {
    const copy = nameNewCopy();
    const files = [testFile("passes"), testFile("skipped"), testFile("slow")];
    makeBare(copy, {
      [testFile("passes")]: PASSES,
      [testFile("skipped")]: withVitest('it.skip("is left out", () => {});'),
      [testFile("slow")]: SLOW,
    });
    const limits = limitsOfFiles(
      {
        [testFile("passes")]: SHORT_LIMIT_MS,
        [testFile("skipped")]: SHORT_LIMIT_MS,
        [testFile("slow")]: LONGER_THAN_A_TEST_MS,
      },
      3,
    );
    const run = await runTests(copy, files, limits);
    expect(run.ending).toBe("passed");
    expect(run.ms).toBeGreaterThan(SHORT_LIMIT_MS);
  });

  it.each([
    ["failed", 'it("fails", async () => { await slowBegan(); expect(1).toBe(2); });'],
    ["could not be loaded", 'await slowBegan();\nthrow new Error("this file cannot be loaded");'],
  ])("is not ended by the limit of a file that %s", async (_how, body) => {
    const copy = nameNewCopy();
    const waits = `import { existsSync } from "node:fs";
const slowBegan = async () => { while (!existsSync("slow-began")) await new Promise((next) => setTimeout(next, 10)); };
`;
    makeBare(copy, {
      [testFile("ends")]: withVitest(`${waits}${body}`),
      [testFile("slow")]:
        `import { writeFileSync } from "node:fs";\nwriteFileSync("slow-began", "");\n${SLOW}`,
    });
    const limits = limitsOfFiles(
      { [testFile("ends")]: SHORT_LIMIT_MS, [testFile("slow")]: LONGER_THAN_A_TEST_MS },
      2,
    );
    const run = await runTests(copy, [testFile("ends"), testFile("slow")], limits);
    expect(run.ending).toBe("failed");
    expect(run.ms).toBeGreaterThan(SHORT_LIMIT_MS);
  });
});

describe("how many files go on at the same time", () => {
  it("is what the limits say, also where the project says another number", async () => {
    const waitsFor = (own: string, other: string) =>
      withVitest(`import { existsSync, writeFileSync } from "node:fs";
writeFileSync("${own}-began", "");
while (!existsSync("${other}-began")) await new Promise((next) => setTimeout(next, 10));
it("passes once the other file goes on too", () => {});`);
    const copy = nameNewCopy();
    makeBare(copy, {
      "vitest.config.ts": "export default { test: { maxWorkers: 1 } };\n",
      [testFile("one")]: waitsFor("one", "other"),
      [testFile("other")]: waitsFor("other", "one"),
    });
    const limits = limitsOfFiles({ [testFile("one")]: 20_000, [testFile("other")]: 20_000 }, 2);
    expect((await runTests(copy, [testFile("one"), testFile("other")], limits)).ending).toBe("passed");
  });
});

describe("what the runner tells of its files", () => {
  it("is not taken for the next run in the same copy", async () => {
    const copy = nameNewCopy();
    const file = testFile("changes");
    const limits = limitsOfFiles({ [file]: 3_000 });
    makeBare(copy, { [file]: withVitest('it("never ends", () => { for (;;) {} });') });
    expect((await runTests(copy, [file], limits)).ending).toBe("timed out");
    writeIn(copy, file, PASSES);
    expect((await runTests(copy, [file], limits)).ending).toBe("passed");
  });

  it("does not reach a run whose test starts a runner of its own", async () => {
    const inner = nameNewCopy();
    const outer = nameNewCopy();
    makeBare(inner, { [testFile("inside")]: PASSES });
    makeBare(outer, {
      [testFile("outside")]: withVitest(`import { runTests } from "${HERE}tools/mutation/src/runs/tests.ts";
it("starts a runner", async () => {
  const limits = { kind: "whole run", timeoutMs: ${TIME_OF_A_TEST_MS}, workers: 1 };
  expect((await runTests(${JSON.stringify(inner)}, ["${testFile("inside")}"], limits)).ending).toBe("passed");
}, ${TIME_OF_A_TEST_MS});`),
    });
    const limits = limitsOfFiles({ [testFile("outside")]: LONGER_THAN_A_TEST_MS });
    expect((await runTests(outer, [testFile("outside")], limits)).ending).toBe("passed");
    const outside = join(realpathSync(outer), testFile("outside"));
    expect(newsLeftIn(outer)).toEqual([`started ${outside}`, `ended ${outside}`]);
    const inside = join(realpathSync(inner), testFile("inside"));
    expect(newsLeftIn(inner)).toEqual([`started ${inside}`, `ended ${inside}`]);
  });
});

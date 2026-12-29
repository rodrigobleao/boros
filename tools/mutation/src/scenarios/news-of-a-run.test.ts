import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { lineOfFileNews } from "../runs/file-news.ts";
import { type Limits, runTests } from "../runs/tests.ts";
import { isNoSuchProcess } from "../shared/absent.ts";

const TIME_OF_A_TEST_MS = 60_000;
const LONGER_THAN_A_TEST_MS = 10 * TIME_OF_A_TEST_MS;

vi.setConfig({ testTimeout: TIME_OF_A_TEST_MS });

const folder = mkdtempSync(join(tmpdir(), "boros-news-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const RUNNER = { folder: "", program: "runner.mjs" };
const FILE = "a.test.ts";

let copies = 0;

function makeCopyWithRunner(body: string): string {
  const copy = realpathSync(mkdtempSync(join(folder, `copy-${++copies}-`)));
  const program = `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const named = "--outputFile.borosFileNews=";
const news = process.argv.find((word) => word.startsWith(named)).slice(named.length);
const file = ${JSON.stringify(join(copy, FILE))};
const atMs = Number(process.hrtime.bigint()) / 1e6;
const tellFileNews = (event) => appendFileSync(news, JSON.stringify({ event, file, atMs }) + "\\n");
${body}
`;
  writeFileSync(join(copy, RUNNER.program), program);
  return copy;
}

function limitsOf(timeoutMs: number, quietMs: number): Limits {
  return { kind: "each file", timeoutMsOfFile: new Map([[FILE, timeoutMs]]), quietMs, workers: 1 };
}

function isGoingOn(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (isNoSuchProcess(error)) return false;
    throw error;
  }
}

describe("a run whose runner tells of its files", () => {
  it("is ended by the quiet time when no file ever starts", async () => {
    const copy = makeCopyWithRunner("setInterval(() => {}, 1_000);");
    const run = await runTests(copy, [FILE], limitsOf(LONGER_THAN_A_TEST_MS, 1_000), RUNNER);
    expect(run.ending).toBe("timed out");
  });

  it("counts an end that was told in time and not read yet", async () => {
    const copy = makeCopyWithRunner(`tellFileNews("started");
setInterval(() => { if (readFileSync(news, "utf8").includes("ended")) process.exit(0); }, 10);`);
    const news = join(copy, ".boros-mutation-file-news.jsonl");
    const readClock = process.hrtime.bigint;
    const longAfterTheLimitNs = 100n * 1_000_000_000n;
    vi.spyOn(process.hrtime, "bigint").mockImplementation(() => {
      const now = readClock();
      const told = existsSync(news) ? readFileSync(news, "utf8") : "";
      if (!told.includes("started") || told.includes("ended")) return now;
      const atMs = Number(now) / 1e6;
      appendFileSync(news, lineOfFileNews({ event: "ended", file: join(copy, FILE), atMs }));
      return now + longAfterTheLimitNs;
    });
    const run = await runTests(copy, [FILE], limitsOf(500, LONGER_THAN_A_TEST_MS), RUNNER);
    expect(run.ending).toBe("passed");
    expect(readFileSync(news, "utf8")).toContain("ended");
  });

  it("leaves a line that is not whole yet for the next look", async () => {
    const copy = makeCopyWithRunner(`appendFileSync(news, '{"event":"star');
setTimeout(() => {}, 300);`);
    const run = await runTests(copy, [FILE], limitsOf(50, LONGER_THAN_A_TEST_MS), RUNNER);
    expect(run.ending).toBe("passed");
  });

  it("is ended, and is a failure, when what the runner told cannot be read", async () => {
    const copy = makeCopyWithRunner(`writeFileSync("number-of-the-runner", String(process.pid));
appendFileSync(news, "this is no news\\n");
setInterval(() => {}, 1_000);`);
    const run = runTests(copy, [FILE], limitsOf(100, LONGER_THAN_A_TEST_MS), RUNNER);
    await expect(run).rejects.toThrow(SyntaxError);
    const runner = Number(readFileSync(join(copy, "number-of-the-runner"), "utf8"));
    await vi.waitUntil(() => !isGoingOn(runner), { timeout: TIME_OF_A_TEST_MS });
  });

  it("is not looked at again before a file could be over its limit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const readClock = vi.spyOn(process.hrtime, "bigint");
    const run = runTests(makeCopyWithRunner(""), [FILE], limitsOf(50_000, LONGER_THAN_A_TEST_MS), RUNNER);
    const looksAtTheStart = readClock.mock.calls.length;
    vi.advanceTimersByTime(49_999);
    expect(readClock).toHaveBeenCalledTimes(looksAtTheStart);
    vi.advanceTimersByTime(1);
    expect(readClock).toHaveBeenCalledTimes(looksAtTheStart + 1);
    expect((await run).ending).toBe("passed");
  });

  it("is not looked at again once it ended", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const copy = makeCopyWithRunner('tellFileNews("started");');
    const run = await runTests(copy, [FILE], limitsOf(50_000, LONGER_THAN_A_TEST_MS), RUNNER);
    expect(run.ending).toBe("passed");
    expect(vi.getTimerCount()).toBe(0);
  });
});

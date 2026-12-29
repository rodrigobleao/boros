import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { writeShellProgram } from "../../testing/programs.ts";
import {
  type EndOfServe,
  MAX_LAST_PRINTED_CHARS,
  MAX_REMEMBERED_CHARS,
  type ServedVersion,
  startServedVersion,
} from "../served-version.ts";

const LONGER_THAN_ANY_TEST_MS = 600_000;

let folder: string;
let output: string[];
let errorOutput: string[];
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-served-")));
  output = [];
  errorOutput = [];
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const OUTPUTS = {
  writeOutput: (text: string) => output.push(text),
  writeErrorOutput: (text: string) => errorOutput.push(text),
};

function startScript(
  script: string,
  limit: { readonly timeToEndMs?: number; readonly timeForLastOutputMs?: number } = {},
): ServedVersion {
  const program = writeShellProgram(folder, "serve", script);
  return startServedVersion({ program, args: ["one", "two words"], ...limit }, OUTPUTS);
}

function endOf(script: string): Promise<EndOfServe> {
  return startScript(script).ended;
}

function endOfPrinting(text: string): Promise<EndOfServe> {
  const file = join(folder, "text");
  writeFileSync(file, text);
  return endOf(`cat '${file}'`);
}

async function waitForFile(name: string): Promise<void> {
  await waitOnTheClockUntil(() => existsSync(join(folder, name)));
}

describe("the process of a version that serves", () => {
  it("passes on what it prints, each output to its own, and ends with its exit code", async () => {
    const served = startScript('echo "$$ $1 $2"; echo warned >&2; exit 5');

    expect(await served.ended).toMatchObject({ exitCode: 5, how: "it ended with exit code 5" });
    expect(output.join("")).toBe(`${served.pid} one two words\n`);
    expect(errorOutput.join("")).toBe("warned\n");
  });

  it("keeps the last that it printed on both outputs", async () => {
    const { lastPrinted } = await endOf("echo first\necho second >&2");

    expect(lastPrinted.split("\n").sort()).toEqual(["first", "second"]);
  });

  it("passes on whole a character that is written in two pieces", async () => {
    await endOf("printf 'caf\\303'; sleep 0.2; printf '\\251'");

    expect(output.join("")).toBe("café");
  });

  it.each([
    ["one under", MAX_LAST_PRINTED_CHARS - 1, MAX_LAST_PRINTED_CHARS],
    ["exactly", MAX_LAST_PRINTED_CHARS, MAX_LAST_PRINTED_CHARS],
  ])("keeps no more of a long output than its end, %s the limit", async (_what, filling, kept) => {
    const { lastPrinted } = await endOf(`printf 'a'; head -c ${filling} /dev/zero | tr '\\0' b`);

    expect(lastPrinted).toHaveLength(kept);
    expect(lastPrinted.startsWith("a")).toBe(filling < MAX_LAST_PRINTED_CHARS);
    expect(lastPrinted.endsWith("bbb")).toBe(true);
  });

  it("keeps a mark in place of a line that holds a key, also when the cut goes through that line", async () => {
    expect((await endOfPrinting(TEXT_WITH_KEY)).lastPrinted).toBe(TEXT_WITH_MARK);
    for (const text of writeTextsWithKeyAtCut(MAX_LAST_PRINTED_CHARS)) {
      const { lastPrinted } = await endOfPrinting(text);
      expect(lastPrinted).toContain(MARK_OF_PRINTED_KEY);
      expect(holdsPartOfPrintedKey(lastPrinted)).toBe(false);
    }
  });

  it("forgets what was printed long before the end, also when a mark takes the place of what came after it", async () => {
    const early = "e".repeat(1_000);
    const line = `${PRINTED_KEY} `.padEnd(MAX_REMEMBERED_CHARS - 401, ".");

    const { lastPrinted } = await endOfPrinting(`${early}\n${line}`);

    expect(lastPrinted).toBe(`${"e".repeat(400)}\n${MARK_OF_PRINTED_KEY}`);
  });

  it("says by which signal it was ended, with the exit code that a shell gives for it", async () => {
    expect(await endOf("kill -KILL $$")).toMatchObject({ exitCode: 137, how: "it was ended by SIGKILL" });
  });

  it("ends as failed, and says why, when it cannot be started", async () => {
    const program = join(folder, "gone");

    expect(await startServedVersion({ program, args: [] }, OUTPUTS).ended).toEqual({
      exitCode: 1,
      how: `it could not be started: spawn ${program} ENOENT`,
      lastPrinted: "",
    });
  });

  it("gives the version nothing to read, so it does not wait for a word of the owner", async () => {
    expect(await endOf("cat; echo read")).toMatchObject({ exitCode: 0, lastPrinted: "read" });
  });

  it("keeps what is still printed after the version ended, until its output is closed", async () => {
    const printsLater = "while kill -0 $$ 2>/dev/null; do sleep 0.01; done; echo later";

    const { ended } = startScript(`(${printsLater}) &\nexit 3`, {
      timeForLastOutputMs: LONGER_THAN_ANY_TEST_MS,
    });

    expect(await ended).toEqual({ exitCode: 3, how: "it ended with exit code 3", lastPrinted: "later" });
    expect(output.join("")).toBe("later\n");
  });

  it("ends with the version, also when what it left running holds its output open", async () => {
    const end = await endOf(`sleep 60 &\necho $! > '${folder}/left'\necho gone\nexit 3`);

    process.kill(Number(readFileSync(join(folder, "left"), "utf8")), "SIGKILL");
    expect(end).toEqual({ exitCode: 3, how: "it ended with exit code 3", lastPrinted: "gone" });
  });
});

describe("ending a version that serves", () => {
  const SAYS_WHEN_TOLD = "trap 'echo told; exit 6' TERM\n: > ready\nwhile :; do sleep 0.02; done";

  it("is told to end, and closes by itself", async () => {
    const served = startScript(`cd '${folder}'\n${SAYS_WHEN_TOLD}`);
    await waitForFile("ready");

    served.tellToEnd();

    expect(await served.ended).toMatchObject({ exitCode: 6, lastPrinted: "told" });
  });

  it("waits for a version that closes in time", async () => {
    const served = startScript(`cd '${folder}'\n${SAYS_WHEN_TOLD}`);
    await waitForFile("ready");

    served.endInTime();

    expect(await served.ended).toMatchObject({ exitCode: 6, lastPrinted: "told" });
  });

  it("kills a version that does not close in time", async () => {
    const served = startScript(`cd '${folder}'\ntrap '' TERM\n: > ready\nwhile :; do sleep 0.02; done`, {
      timeToEndMs: 50,
    });
    await waitForFile("ready");

    served.endInTime();

    expect(await served.ended).toMatchObject({ exitCode: 137, how: "it was ended by SIGKILL" });
  });

  it("asks nothing of a version that ended already", async () => {
    const served = startScript("exit 2");
    await served.ended;

    served.endInTime();

    expect(await served.ended).toMatchObject({ exitCode: 2 });
  });
});

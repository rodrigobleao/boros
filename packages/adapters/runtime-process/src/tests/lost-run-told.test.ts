import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_TROUBLE_CHARS } from "@boros/application";
import {
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  RecordedTroubles,
  runRequest,
  TEXT_WITH_KEY,
} from "@boros/application/testing";
import { type LostStart, nodeJob } from "@boros/jobs";
import { leaveFolderOfLostJob } from "@boros/jobs/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const POLL_MS = 50;
const LONGEST_OUTPUT_END_BYTES = 4 * 1024;
const LAST_ALIVE = "2026-12-24T10:57:02.250Z";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-lost-run-told-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function runtimeThatTells() {
  const troubles = new RecordedTroubles();
  const runtime = new ProcessRuntime(join(root, "runs"), (dir) => nodeJob(RUNNER, [dir]), POLL_MS, troubles);
  return { runtime, troubles };
}

function askFor(instructions: string) {
  const path = join(root, "workspace");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "words.txt"), TEXT_WITH_KEY);
  return runRequest({ path, id: "run-1", instructions, limits: { costUsd: 1, timeoutMs: 60_000 } });
}

async function wordsToldOf(lost: LostStart): Promise<{ readonly words: string; readonly facts: string }> {
  const { runtime, troubles } = runtimeThatTells();
  const { run } = askFor("count");
  const folder = runtime.folderOfRun(run);
  leaveFolderOfLostJob(folder, lost);
  expect(await runtime.resume(run)).toBeUndefined();
  expect(troubles.told).toHaveLength(1);
  const facts = `The run run-1 of the stream ${run.stream} was lost without a report, and is started again: `;
  return { words: troubles.told[0]?.wrong.join() ?? "", facts: `${facts}HOW. Its folder is ${folder}.` };
}

const life = { lastAliveAtMs: Date.parse(LAST_ALIVE), ranForMs: 3_422_250 };

describe("the trouble of a run that was lost", () => {
  it.each([
    [{ kind: "exit_code", exitCode: 7 }, "its process ended with the exit code 7"],
    [{ kind: "signal", signal: "SIGKILL" }, "its process was ended by the signal SIGKILL"],
    [{ kind: "ended_by_boros" }, "boros ended its process"],
    [{ kind: "not_known" }, "boros does not know how its process ended"],
  ] as const)(
    "says how its process ended, its life and the end of what it printed, but for its keys: %j",
    async (ending, how) => {
      const { words, facts } = await wordsToldOf({
        start: "5f0c",
        ending,
        ...life,
        outputEnd: TEXT_WITH_KEY,
      });
      const lived = `${how}, last alive at ${LAST_ALIVE}, had run for 57m 2s`;
      expect(words).toBe(
        `${facts.replace("HOW", lived)} The end of what it printed: the first line ${MARK_OF_PRINTED_KEY} the last line`,
      );
    },
  );

  it("fits its line, with every fact and the very end of what was printed", async () => {
    const outputEnd = `${"y".repeat(3_000)}the end`;
    const { words, facts } = await wordsToldOf({ start: "5f0c", ending: { kind: "not_known" }, outputEnd });
    expect(words).toHaveLength(MAX_TROUBLE_CHARS);
    const how = "boros does not know how its process ended";
    expect(words.startsWith(`${facts.replace("HOW", how)} The end of what it printed: yyy`)).toBe(true);
    expect(words.endsWith("ythe end")).toBe(true);
  });
});

describe("the trouble of a run whose output was cut where it is kept from", () => {
  it("holds no part of a key that was cut there", async () => {
    const outputEnd = `${PRINTED_KEY.slice(9)} was refused`.padEnd(LONGEST_OUTPUT_END_BYTES, "\n");
    const { words, facts } = await wordsToldOf({
      start: "5f0c",
      ending: { kind: "ended_by_boros" },
      outputEnd,
    });
    const toldFacts = facts.replace("HOW", "boros ended its process");
    expect(words).toBe(`${toldFacts} The end of what it printed: was refused`);
  });
});

describe("a run whose process ends by itself without a report", () => {
  it.each([
    { how: "exits with a code", word: "exit", said: "its process ended with the exit code 7" },
    { how: "is killed by a signal", word: "die", said: "its process was ended by the signal SIGKILL" },
  ])("fails with how it ended when it $how, and is told with what it printed", async ({ word, said }) => {
    const { runtime, troubles } = runtimeThatTells();
    const request = askFor(`print ${word}`);
    const folder = runtime.folderOfRun(request.run);

    const failed = await runtime.start(request).then(String, String);

    expect(failed).toContain(`The run ended without a report: ${said}, last alive at `);
    expect(failed.endsWith(`. Its folder is ${folder}.`)).toBe(true);

    expect(await runtime.resume(request.run)).toBeUndefined();
    const words = troubles.told[0]?.wrong.join() ?? "";
    expect(words).toContain(`and is started again: ${said}, last alive at `);
    expect(words.endsWith(`printed: the first line ${MARK_OF_PRINTED_KEY} the last line`)).toBe(true);
    expect(words + failed).not.toContain(PRINTED_KEY);
  });
});

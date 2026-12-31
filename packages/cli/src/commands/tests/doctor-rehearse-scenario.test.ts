import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startOf } from "@boros/jobs";
import { gitOutput } from "@boros/workspace-git";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { ALL_OK, doctorBench, marked, USUAL } from "../../testing/doctor-command.ts";
import type { TestInstallation } from "../../testing/installation.ts";

vi.setConfig({ testTimeout: 120_000 });

const ESCAPE = "\u001b";

const bench = doctorBench();
let installed: TestInstallation;
let notes: string;
let namesBefore: Awaited<ReturnType<typeof readNamesAndWorktrees>>;

async function readNamesAndWorktrees() {
  const { repository } = installed.project;
  return {
    names: await gitOutput(repository, ["for-each-ref", "--format=%(refname) %(objectname)"]),
    worktrees: await gitOutput(repository, ["worktree", "list", "--porcelain"]),
  };
}

beforeEach(async () => {
  installed = bench.installed();
  notes = join(installed.folder, "notes.txt");
  namesBefore = await readNamesAndWorktrees();
});

async function expectOnlyRecordOfPlacesLeft(): Promise<void> {
  expect(await readNamesAndWorktrees()).toEqual(namesBefore);
  expect(readdirSync(installed.dataDir)).toEqual(["known-places"]);
}

function writeProjectWith(more: object): void {
  writeFileSync(join(installed.folder, "project.json"), JSON.stringify({ ...installed.project, ...more }));
}

function takeLinesFromRehearsalOn(output: string): string[] {
  const lines = output.split("\n");
  const start = lines.findIndex((line) => line.includes("rehearsal of the gates"));
  expect(marked(lines.slice(0, start).join("\n"))).toEqual(ALL_OK);
  return lines.slice(start);
}

describe("boros doctor --rehearse, from the command line", () => {
  it("ends with 0 when the gate of a project reads the log of the repository, and leaves nothing but the record of the places behind", async () => {
    const readsTheLog = 'test "$(git log -1 --format=%s)" = "Start the project"';
    writeProjectWith({ gates: [{ name: "history", command: ["sh", "-c", readsTheLog] }] });

    const result = bench.boros("doctor", "--rehearse", ...USUAL);

    expect(result.stderr).toBe("");
    expect(takeLinesFromRehearsalOn(result.stdout)).toEqual([
      "ok     rehearsal of the gates (shop) The setup and the gates of the project passed on its trunk.",
      "",
      "22 looked at: 10 ok, 0 warn, 0 wrong, 12 absent. boros has what it needs here.",
      "",
    ]);
    expect(result.status).toBe(0);
    await expectOnlyRecordOfPlacesLeft();
  });

  it("names a gate that fails with its exit code and its first lines, runs no gate after it, and ends with 1", async () => {
    const fails = `console.log("${ESCAPE}[31mFAIL${ESCAPE}[39m a.test.ts\\n1 failed"); process.exit(3)`;
    const writes = 'require("node:fs").writeFileSync(process.env.NOTES, "it ran")';
    writeProjectWith({
      gates: [
        { name: "tests", command: ["node", "-e", fails] },
        { name: "after", command: ["node", "-e", writes] },
      ],
      environment: { NOTES: notes },
    });

    const result = bench.boros("doctor", "--rehearse", ...USUAL);

    expect(result.stderr).toBe("");
    expect(takeLinesFromRehearsalOn(result.stdout)).toEqual([
      'WRONG  rehearsal of the gates (shop) The gate "tests" ran on the trunk and failed: it ended with exit code 3.',
      "       said: The first lines that it printed:",
      "       said: FAIL a.test.ts",
      "       said: 1 failed",
      expect.stringMatching(/^ {7}do: The trunk passed its gates to become the trunk, /),
      "",
      "22 looked at: 9 ok, 0 warn, 1 wrong, 12 absent. boros cannot work here until what is WRONG is put right.",
      "",
    ]);
    expect(result.status).toBe(1);
    expect(existsSync(notes)).toBe(false);
    await expectOnlyRecordOfPlacesLeft();
  });

  it.each(["SIGINT", "SIGTERM"] as const)(
    "ends the gate under way when %s tells it to stop, says so, and leaves nothing but the record of the places behind",
    async (signal) => {
      const lasts = `require("node:fs").writeFileSync(process.env.NOTES, String(process.pid));
        setTimeout(() => {}, 600_000)`;
      writeProjectWith({
        gates: [{ name: "lasts", command: ["node", "-e", lasts] }],
        environment: { NOTES: notes },
      });

      const boros = bench.startBoros("doctor", "--rehearse", ...USUAL);
      const ended = once(boros, "close");
      const output = text(boros.stdout);
      const hasGateNamedItself = () => existsSync(notes) && readFileSync(notes, "utf8") !== "";
      await waitOnTheClockUntil(() => hasGateNamedItself() || boros.exitCode !== null);
      boros.kill(signal);

      expect(await ended).toEqual([0, null]);
      expect(takeLinesFromRehearsalOn(await output)).toEqual([
        "WARN   rehearsal of the gates (shop) The rehearsal was told to stop before its commands ended. That says nothing of the installation.",
        "       do: Ask for the rehearsal again.",
        "",
        "22 looked at: 9 ok, 1 warn, 0 wrong, 12 absent. boros has what it needs here.",
        "",
      ]);
      await expectOnlyRecordOfPlacesLeft();
      const pidOfGate = Number(readFileSync(notes, "utf8"));
      await waitOnTheClockUntil(async () => (await startOf(pidOfGate)) === undefined);
    },
  );
});

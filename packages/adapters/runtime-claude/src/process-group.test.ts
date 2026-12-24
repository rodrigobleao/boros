import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ProcessGroups } from "./process-group.ts";
import {
  exited,
  nodeProgram,
  programThatHangs,
  saidFirst,
  stillRunning,
  untilEnded,
} from "./testing/processes.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-group-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A program that floods its error output, which nobody reads, and says so once all of it is written. */
const FLOODS = 'process.stderr.write("x".repeat(4_000_000), () => process.stdout.write("written\\n"));';

describe("programs started in a process group of their own", () => {
  it("are ended with every program they started", async () => {
    const groups = new ProcessGroups();
    const pids = await stillRunning(groups.spawn(programThatHangs()).stdout);
    expect(pids).toHaveLength(2);

    groups.end();
    // A program left behind would make this wait for ever, and the time limit of the test tells it.
    await untilEnded(pids);
  });

  it("run in the folder and with the environment that the Agent SDK asks for", async () => {
    const asked = nodeProgram('process.stdout.write(process.cwd() + " " + process.env.BOROS_PROBE + "\\n");');
    const groups = new ProcessGroups();
    const said = saidFirst(
      groups.spawn({ ...asked, cwd: folder, env: { ...asked.env, BOROS_PROBE: "asked" } }).stdout,
    );
    expect(await said).toBe(`${folder} asked`);
    groups.end();
  });

  it("do not wait on an error output that nobody reads", async () => {
    const groups = new ProcessGroups();
    // A pipe that nobody reads fills and stops the program: this would wait until the time limit of the test.
    expect(await saidFirst(groups.spawn(nodeProgram(FLOODS)).stdout)).toBe("written");
    groups.end();
  });

  it("end at once a program that is started after the end", async () => {
    const groups = new ProcessGroups();
    groups.end();
    expect(await exited(groups.spawn(programThatHangs()))).toBe("SIGKILL");
  });

  it("take a group that already ended for no error", async () => {
    const groups = new ProcessGroups();
    expect(await exited(groups.spawn(nodeProgram("")))).toBeNull();
    expect(() => groups.end()).not.toThrow();
  });
});

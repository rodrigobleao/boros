import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { LEADER_END_GRACE_MS } from "../constants.ts";
import { ProcessGroups } from "../process-group.ts";
import {
  endGroupsLeft,
  exited,
  nodeProgram,
  programThatHangs,
  refuseToEndGroup,
  saidFirst,
  stillRunning,
  untilEnded,
} from "../testing/processes.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "boros-group-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** A program that floods its error output, which nobody reads, and says so once all of it is written. */
const FLOODS = 'process.stderr.write("x".repeat(4_000_000), () => process.stdout.write("written\\n"));';

const ENDS_ITSELF_WHEN_ASKED = [
  'process.on("SIGTERM", () => process.exit());',
  "setInterval(() => {}, 1000);",
  'process.stdout.write("ready\\n");',
].join("\n");

const NOT_STARTED = "The program was not started: the session that asked for it is over.";

const programsOfThisProcess = () =>
  process.getActiveResourcesInfo().filter((resource) => resource === "ProcessWrap").length;

describe("programs started in a process group of their own", () => {
  it("are ended with every program they started", async () => {
    const groups = new ProcessGroups();
    const pids = await stillRunning(groups.spawn(programThatHangs()).stdout);
    expect(pids).toHaveLength(2);

    expect(await groups.end()).toEqual([]);
    // A program left behind would make this wait for ever, and the time limit of the test tells it.
    await untilEnded(pids);
  });

  it("are ended without being asked, as a program may not do as it is asked", async () => {
    const groups = new ProcessGroups();
    const program = groups.spawn(nodeProgram(ENDS_ITSELF_WHEN_ASKED));
    const endedBy = exited(program);
    expect(await saidFirst(program.stdout)).toBe("ready");
    expect(await groups.end()).toEqual([]);
    expect(await endedBy).toBe("SIGKILL");
  });

  it("run in the folder and with the environment that the Agent SDK asks for", async () => {
    const asked = nodeProgram('process.stdout.write(process.cwd() + " " + process.env.BOROS_PROBE + "\\n");');
    const groups = new ProcessGroups();
    const said = saidFirst(
      groups.spawn({ ...asked, cwd: folder, env: { ...asked.env, BOROS_PROBE: "asked" } }).stdout,
    );
    expect(await said).toBe(`${folder} asked`);
    await groups.end();
  });

  it("do not wait on an error output that nobody reads", async () => {
    const groups = new ProcessGroups();
    // A pipe that nobody reads fills and stops the program: this would wait until the time limit of the test.
    expect(await saidFirst(groups.spawn(nodeProgram(FLOODS)).stdout)).toBe("written");
    await groups.end();
  });

  it("start no program after the end, and tell the one who asked for it", async () => {
    const groups = new ProcessGroups();
    expect(await groups.end()).toEqual([]);
    const programsBefore = programsOfThisProcess();
    expect(() => groups.spawn(programThatHangs())).toThrow(NOT_STARTED);
    expect(programsOfThisProcess()).toBe(programsBefore);
  });

  it("take a group that already ended for no error", async () => {
    const groups = new ProcessGroups();
    expect(await exited(groups.spawn(nodeProgram("")))).toBeNull();
    expect(await groups.end()).toEqual([]);
  });

  it("have nothing to end of a program that could not be started", async () => {
    const groups = new ProcessGroups();
    const missing = groups.spawn({ ...programThatHangs(), command: join(folder, "no-such-program") });
    const failed = new Promise((resolve) => missing.on("error", resolve));
    expect(await groups.end()).toEqual([]);
    expect(await failed).toMatchObject({ code: "ENOENT" });
  });
});

describe("a process group that the system refuses to end", () => {
  afterEach(() => {
    vi.useRealTimers();
    endGroupsLeft();
  });

  const pidOf = (program: object) => Number(Reflect.get(program, "pid"));
  const notEnded = (pid: number, code: string) =>
    `The programs of the process group ${pid} could not be ended: kill ${code}.`;

  it("is gone when the system finds no such group", async () => {
    const groups = new ProcessGroups();
    refuseToEndGroup(pidOf(groups.spawn(programThatHangs())), "ESRCH");
    expect(await groups.end()).toEqual([]);
  });

  it("is gone when its leader was seen to end before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const groups = new ProcessGroups();
    const [ended, killed] = [groups.spawn(nodeProgram("")), groups.spawn(programThatHangs())];
    killed.kill("SIGKILL");
    expect(await Promise.all([exited(ended), exited(killed)])).toEqual([null, "SIGKILL"]);
    refuseToEndGroup(pidOf(ended), "EPERM");
    refuseToEndGroup(pidOf(killed), "EPERM");
    expect(await groups.end()).toEqual([]);
  });

  it("takes a group whose leader ends right after the system refused to end it for one that is gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const groups = new ProcessGroups();
    const leader = groups.spawn(programThatHangs());
    refuseToEndGroup(pidOf(leader), "EPERM");
    const ending = groups.end();
    expect(vi.getTimerCount()).toBe(1);
    leader.kill("SIGKILL");
    expect(await ending).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is told when its leader goes on, and the group after it is ended without waiting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const groups = new ProcessGroups();
    const first = groups.spawn(programThatHangs());
    const pidsOfSecond = await stillRunning(groups.spawn(programThatHangs()).stdout);
    refuseToEndGroup(pidOf(first), "EPERM");
    const ending = groups.end();
    await untilEnded(pidsOfSecond);

    await vi.advanceTimersByTimeAsync(LEADER_END_GRACE_MS - 1);
    expect(await Promise.race([ending, Promise.resolve("still waiting")])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(await ending).toEqual([notEnded(pidOf(first), "EPERM")]);
  });

  it("is the only one told when a program is asked for while its leader is waited for", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const groups = new ProcessGroups();
    const leader = groups.spawn(programThatHangs());
    refuseToEndGroup(pidOf(leader), "EPERM");
    const ending = groups.end();
    const programsBefore = programsOfThisProcess();
    expect(() => groups.spawn(programThatHangs())).toThrow(NOT_STARTED);
    expect(programsOfThisProcess()).toBe(programsBefore);

    await vi.advanceTimersByTimeAsync(LEADER_END_GRACE_MS);
    expect(await ending).toEqual([notEnded(pidOf(leader), "EPERM")]);
  });

  it("is told at once for any other failure, each group by its own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const groups = new ProcessGroups();
    const pids = [groups.spawn(programThatHangs()), groups.spawn(programThatHangs())].map(pidOf);
    for (const pid of pids) refuseToEndGroup(pid, "EINVAL");
    expect(await groups.end()).toEqual(pids.map((pid) => notEnded(pid, "EINVAL")));
  });
});

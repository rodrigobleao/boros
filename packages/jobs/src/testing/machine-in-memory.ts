import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { type JobRecord, readJson, writeWhole } from "../job-files.ts";
import { NoAnswerAboutProcesses } from "../no-answer.ts";
import type { LivingProcess, MarkedProcess } from "../process-rows.ts";

export const looks = { listMarkedProcesses: vi.fn(), listLivingProcesses: vi.fn() };
export const table = {
  askAboutProcess: vi.fn(),
  startOf: vi.fn(),
  membersOf: vi.fn(),
  listMembersOfEveryGroup: vi.fn(),
  kill: vi.fn(),
  killGroup: vi.fn(),
};
export const sleep = vi.fn();

const WHY_NOT_ASKED = "spawn /bin/ps EPERM";
export const NO_ANSWER = new NoAnswerAboutProcesses(WHY_NOT_ASKED);

export const SAID_GONE = {
  kind: "ps_exited",
  exitCode: 1,
  isCutByLimit: false,
  printed: "",
  complaint: "gone",
};
export const SAID_NOTHING = { kind: "ps_not_asked", why: WHY_NOT_ASKED };

async function answerAsStartOfTells(pid: number): Promise<object> {
  try {
    const startedAt: unknown = await table.startOf(pid);
    if (startedAt === undefined) return SAID_GONE;
    return { kind: "ps_exited", exitCode: 0, isCutByLimit: false, printed: `S    ${startedAt}\n` };
  } catch (error) {
    if (error === NO_ANSWER) return SAID_NOTHING;
    throw error;
  }
}

export const MARK = "5f0c-first";
export const LEADER = 100;
export const ENDED = { state: "ended", result: { exitCode: 0 } };

export const LONG_AGO = new Date(0);

export const processOf = (pid: number, parts: Partial<MarkedProcess> = {}): MarkedProcess => ({
  pid,
  parent: 1,
  group: pid,
  startedAt: `tick ${pid}`,
  marks: [],
  ...parts,
});
export const marked = (pid: number, parts: Partial<MarkedProcess> = {}): MarkedProcess =>
  processOf(pid, { marks: [MARK], ...parts });
export const record = (pid: number): JobRecord => ({ pid, startedAt: `tick ${pid}` });

export const signalled = (): unknown[] => table.kill.mock.calls.map(([pid]) => pid);

export class JobOnMachineInMemory {
  root = "";
  dir = "";
  machine: MarkedProcess[] = [];
  startedAfterTheJob: number[] = [];

  inFolder(name: string): string {
    return join(this.dir, name);
  }

  leaveResult(): void {
    writeWhole(this.inFolder("result.json"), ENDED.result);
  }

  loseBeforeItNamedItself(): void {
    rmSync(this.inFolder("job.json"));
    utimesSync(this.inFolder("spawned"), LONG_AGO, LONG_AGO);
  }

  nameItself(leader: number): void {
    writeWhole(this.inFolder("job.json"), record(leader));
    utimesSync(this.inFolder("job.json"), LONG_AGO, LONG_AGO);
  }

  signalLifeAt(instantMs: number): void {
    writeFileSync(this.inFolder("alive"), "");
    utimesSync(this.inFolder("alive"), new Date(instantMs), new Date(instantMs));
  }

  startAgainInFolder(mark: string, leader: number): void {
    for (const name of ["job.json", "result.json", "processes.json"])
      rmSync(this.inFolder(name), { force: true });
    writeWhole(this.inFolder("spawned"), mark);
    this.nameItself(leader);
  }

  endingsKept(): unknown {
    return readJson(this.inFolder("endings.json"));
  }

  leaveLeaderOutOfNextList(): void {
    const listed = this.machine.filter(({ pid }) => pid !== LEADER);
    looks.listMarkedProcesses.mockResolvedValueOnce(listed);
    table.listMembersOfEveryGroup.mockResolvedValueOnce(
      listed.map(({ pid, group }) => ({ pid, group, startedAtMs: 0 })),
    );
  }

  pidsLeft(): number[] {
    return this.machine.map(({ pid }) => pid);
  }

  takeAway(...pids: number[]): void {
    this.machine = this.machine.filter(({ pid }) => !pids.includes(pid));
  }

  withoutMarks(): LivingProcess[] {
    return this.machine.map(({ marks: _, ...living }) => living);
  }

  private membersOfGroup(group: number): number[] {
    return this.machine.filter((one) => one.group === group).map(({ pid }) => pid);
  }

  private startInTime(pid: number): number {
    return this.startedAfterTheJob.includes(pid) ? Number.POSITIVE_INFINITY : 0;
  }

  setUp(): void {
    this.root = mkdtempSync(join(tmpdir(), "boros-ending-of-job-"));
    this.dir = join(this.root, "job");
    mkdirSync(this.dir);
    writeWhole(this.inFolder("spawned"), MARK);
    this.nameItself(LEADER);
    this.machine = [];
    this.startedAfterTheJob = [];
    for (const asked of [...Object.values(looks), ...Object.values(table), sleep]) asked.mockReset();
    looks.listMarkedProcesses.mockImplementation(async () => this.machine);
    looks.listLivingProcesses.mockImplementation(async () => this.withoutMarks());
    table.startOf.mockImplementation(async (pid) => this.machine.find((one) => one.pid === pid)?.startedAt);
    table.askAboutProcess.mockImplementation(answerAsStartOfTells);
    table.membersOf.mockImplementation(async (group) =>
      this.membersOfGroup(group).map((pid) => ({ pid, startedAtMs: this.startInTime(pid) })),
    );
    table.listMembersOfEveryGroup.mockImplementation(async () =>
      this.machine.map(({ pid, group }) => ({ pid, group, startedAtMs: this.startInTime(pid) })),
    );
    table.kill.mockImplementation((pid) => this.takeAway(pid));
    table.killGroup.mockImplementation((group) => this.takeAway(...this.membersOfGroup(group)));
    sleep.mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
    });
  }

  tearDown(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

export function jobOnMachineInMemory(): JobOnMachineInMemory {
  const job = new JobOnMachineInMemory();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    job.setUp();
  });
  afterEach(() => {
    vi.useRealTimers();
    job.tearDown();
  });
  return job;
}

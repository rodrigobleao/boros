import { setTimeout as sleep } from "node:timers/promises";
import { ORPHAN_MARGIN_MS, PAUSE_AFTER_NO_ANSWER_MS, REAP_POLL_MS, REAP_TIMEOUT_MS } from "./constants.ts";
import { endProcessesOutsideGroup } from "./end-outside-group.ts";
import { isEndingOver, noteLeaderAboutToEnd } from "./ended-processes.ts";
import { type JobRecord, lastSignOfLife, recordOf } from "./job-files.ts";
import { processesNamedInFolder } from "./job-processes.ts";
import { NoAnswerAboutProcesses } from "./no-answer.ts";
import { kill, killGroup, type Member, membersOf, startOf } from "./process-table.ts";

type MembersOfGroup = (group: number) => Promise<Member[]>;

export async function orphansOf(
  dir: string,
  group: number,
  membersOfGroup: MembersOfGroup,
): Promise<Member[]> {
  const lastSign = lastSignOfLife(dir);
  if (lastSign === undefined) return [];
  // why: by the time anyone looks, the number of the group may belong to processes that have nothing to do with the job; held by "is a program that was given the number of the job itself, with its group"
  return (await membersOfGroup(group)).filter((member) => member.startedAtMs <= lastSign + ORPHAN_MARGIN_MS);
}

type Numbered = { readonly pid: number };

function numbersOfProcesses(processes: readonly Numbered[]): string {
  return processes.map(({ pid }) => pid).join(", ") || "none";
}

async function endGroupOfJob(dir: string, start: string, leader: JobRecord): Promise<readonly Numbered[]> {
  if ((await startOf(leader.pid)) === leader.startedAt) {
    noteLeaderAboutToEnd(dir, start);
    killGroup(leader.pid);
  }
  const left = await orphansOf(dir, leader.pid, membersOf);
  for (const member of left) kill(member.pid);
  return left;
}

async function endWhatIsLeftOfJob(dir: string, start: string): Promise<readonly Numbered[]> {
  const leader = recordOf(dir);
  const leftInGroup = leader === undefined ? [] : await endGroupOfJob(dir, start, leader);
  return leftInGroup.length > 0 ? leftInGroup : endProcessesOutsideGroup(dir, start, leader?.pid);
}

async function endWhatIsLeftIfAnswered(dir: string, start: string): Promise<readonly Numbered[] | undefined> {
  try {
    return await endWhatIsLeftOfJob(dir, start);
  } catch (error) {
    if (error instanceof NoAnswerAboutProcesses) return undefined;
    throw error;
  }
}

export async function endWhatStartLeftRunning(dir: string, start: string): Promise<void> {
  let deadline = Date.now() + REAP_TIMEOUT_MS;
  let left: readonly Numbered[] = [];
  try {
    left = processesNamedInFolder(dir);
    while (!isEndingOver(dir, start)) {
      const lookedAtMs = Date.now();
      const found = await endWhatIsLeftIfAnswered(dir, start);
      left = found ?? left;
      if (found === undefined) await sleep(PAUSE_AFTER_NO_ANSWER_MS);
      if (found === undefined || found.length === 0) {
        deadline += Date.now() - lookedAtMs;
        continue;
      }
      if (Date.now() > deadline) throw new Error("They do not end.");
      await sleep(REAP_POLL_MS);
    }
  } catch (error) {
    const known = `The last ones known: ${numbersOfProcesses(left)}.`;
    throw new Error(`Processes of the job in ${dir} may be left. ${known} ${String(error)}`, {
      cause: error,
    });
  }
}

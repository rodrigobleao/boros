import { setTimeout as sleep } from "node:timers/promises";
import { ORPHAN_MARGIN_MS, PAUSE_AFTER_NO_ANSWER_MS, REAP_POLL_MS, REAP_TIMEOUT_MS } from "./constants.ts";
import {
  endOutsideGroupUnlessLeaderLives,
  endProcessesOutsideGroup,
  LEADER_IS_ALIVE,
} from "./end-outside-group.ts";
import { isEndingOver, noteLeaderAboutToEnd } from "./ended-processes.ts";
import { type JobRecord, lastSignOfLife, recordOf } from "./job-files.ts";
import { processesNamedInFolder } from "./job-processes.ts";
import { answerWithLooksForgotten } from "./looks-kept.ts";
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

export type FoundByEndingOfLostJob = "nothing_left" | typeof LEADER_IS_ALIVE;

type FoundInRound = readonly Numbered[] | typeof LEADER_IS_ALIVE;

type RoundOfEnding = (dir: string, start: string) => Promise<FoundInRound>;

export async function isLeaderAlive({ pid, startedAt }: JobRecord): Promise<boolean> {
  return (await startOf(pid)) === startedAt;
}

async function endGroupWithItsLeader(
  dir: string,
  start: string,
  leader: JobRecord,
): Promise<readonly Numbered[]> {
  if (await isLeaderAlive(leader)) {
    noteLeaderAboutToEnd(dir, start);
    killGroup(leader.pid);
  }
  const left = await orphansOf(dir, leader.pid, membersOf);
  for (const member of left) kill(member.pid);
  return left;
}

async function endNamedJobUnlessLeaderLives(
  dir: string,
  start: string,
  leader: JobRecord,
): Promise<FoundInRound> {
  if (await isLeaderAlive(leader)) return LEADER_IS_ALIVE;
  const inGroup = await orphansOf(dir, leader.pid, membersOf);
  const left = inGroup.filter(({ pid }) => pid !== leader.pid);
  if (left.length < inGroup.length && (await isLeaderAlive(leader))) return LEADER_IS_ALIVE;
  for (const member of left) kill(member.pid);
  return left.length > 0 ? left : endOutsideGroupUnlessLeaderLives(dir, start, leader);
}

async function endJobWithItsLeader(dir: string, start: string): Promise<FoundInRound> {
  const leader = recordOf(dir);
  const leftInGroup = leader === undefined ? [] : await endGroupWithItsLeader(dir, start, leader);
  return leftInGroup.length > 0 ? leftInGroup : endProcessesOutsideGroup(dir, start, leader?.pid);
}

async function endJobUnlessLeaderLives(dir: string, start: string): Promise<FoundInRound> {
  const leader = recordOf(dir);
  if (leader !== undefined) return endNamedJobUnlessLeaderLives(dir, start, leader);
  return endOutsideGroupUnlessLeaderLives(dir, start);
}

async function endRoundIfAnswered(
  endRound: RoundOfEnding,
  dir: string,
  start: string,
): Promise<FoundInRound | undefined> {
  try {
    return await endRound(dir, start);
  } catch (error) {
    if (error instanceof NoAnswerAboutProcesses) return undefined;
    throw error;
  }
}

async function endInRounds(
  endRound: RoundOfEnding,
  dir: string,
  start: string,
): Promise<FoundByEndingOfLostJob> {
  let deadline = Date.now() + REAP_TIMEOUT_MS;
  let left: readonly Numbered[] = [];
  try {
    left = processesNamedInFolder(dir);
    while (!isEndingOver(dir, start)) {
      const lookedAtMs = Date.now();
      const found = await endRoundIfAnswered(endRound, dir, start);
      if (found === LEADER_IS_ALIVE) return LEADER_IS_ALIVE;
      left = found ?? left;
      if (found === undefined) await sleep(PAUSE_AFTER_NO_ANSWER_MS);
      if (found === undefined || found.length === 0) {
        deadline += Date.now() - lookedAtMs;
        continue;
      }
      if (Date.now() > deadline) throw new Error("They do not end.");
      await sleep(REAP_POLL_MS);
    }
    return "nothing_left";
  } catch (error) {
    const known = `The last ones known: ${numbersOfProcesses(left)}.`;
    throw new Error(`Processes of the job in ${dir} may be left. ${known} ${String(error)}`, {
      cause: error,
    });
  }
}

export async function endStartWithItsLeader(dir: string, start: string): Promise<void> {
  await endInRounds(endJobWithItsLeader, dir, start);
}

export async function endWhatLostStartLeft(dir: string, start: string): Promise<FoundByEndingOfLostJob> {
  const found = await endInRounds(endJobUnlessLeaderLives, dir, start);
  return found === LEADER_IS_ALIVE ? answerWithLooksForgotten(found, dir) : found;
}

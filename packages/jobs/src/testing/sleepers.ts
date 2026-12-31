import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { isAbsence } from "@boros/kernel";
import { z } from "zod";
import { lookUpStartAFewTimes } from "../looks-again.ts";
import { kill } from "../process-table.ts";

const LOOK_AGAIN_MS = 25;

const SLEEP = "setTimeout(() => {}, 60000)";

const SleeperSchema = z.object({ parent: z.number(), pid: z.number() });
export type Sleeper = z.infer<typeof SleeperSchema>;

export function startSleeperScript(pidsFile: string, options: object, thenDo = SLEEP): string {
  const spawnOptions = JSON.stringify({ stdio: "ignore", ...options });
  return `
    const { pid } = require("node:child_process").spawn(process.execPath, ["-e", "${SLEEP}"], ${spawnOptions});
    require("node:fs").writeFileSync(${JSON.stringify(pidsFile)}, JSON.stringify({ parent: process.pid, pid }));
    ${thenDo};
  `;
}

export function startSleeperOfNoJob(...args: string[]): number {
  const options = { detached: true, stdio: "ignore", env: {} } as const;
  const { pid = 0 } = spawn(process.execPath, ["-e", SLEEP, ...args], options);
  return pid;
}

export async function waitUntil(holds: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await holds())) await sleep(LOOK_AGAIN_MS);
}

export async function waitUntilGone(pid: number): Promise<void> {
  await waitUntil(async () => (await lookUpStartAFewTimes(pid)) === undefined);
}

export function textOnceWritten(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isAbsence(error)) return "";
    throw error;
  }
}

export async function sleeperNamedIn(pidsFile: string): Promise<Sleeper> {
  await waitUntil(() => textOnceWritten(pidsFile).endsWith("}"));
  return SleeperSchema.parse(JSON.parse(readFileSync(pidsFile, "utf8")));
}

export async function killAndWaitUntilGone(pid: number): Promise<void> {
  kill(pid);
  await waitUntilGone(pid);
}

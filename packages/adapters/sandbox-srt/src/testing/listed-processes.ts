import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

const PS = "/bin/ps";
const LOOK_AGAIN_AT_LIST_MS = 25;

const ProcessesListedSchema = z.array(z.object({ pid: z.number().int().positive() }));

function pidsListedByJob(dir: string): number[] {
  const list = join(dir, "processes.json");
  if (!existsSync(list)) return [];
  return ProcessesListedSchema.parse(JSON.parse(readFileSync(list, "utf8"))).map(({ pid }) => pid);
}

function isLastArgumentOfProcess(pid: number, argument: string): boolean {
  const asked = ["-ww", "-o", "command=", "-p", String(pid)];
  const { error, stdout } = spawnSync(PS, asked, { encoding: "utf8" });
  if (error !== undefined) throw error;
  return stdout.trimEnd().endsWith(` ${argument}`);
}

export async function pidOnceListedByLastArgument(dir: string, argument: string): Promise<number> {
  for (;;) {
    const listed = pidsListedByJob(dir).find((pid) => isLastArgumentOfProcess(pid, argument));
    if (listed !== undefined) return listed;
    await sleep(LOOK_AGAIN_AT_LIST_MS);
  }
}

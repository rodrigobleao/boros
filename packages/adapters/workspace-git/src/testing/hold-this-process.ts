import { existsSync } from "node:fs";

export function holdThisProcessPastLimit(limitMs: number, lastActOfProgram: string): void {
  const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  while (!existsSync(lastActOfProgram)) Atomics.wait(cell, 0, 0, 5);
  Atomics.wait(cell, 0, 0, 2 * limitMs);
}

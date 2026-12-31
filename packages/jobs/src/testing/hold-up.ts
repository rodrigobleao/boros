import { setImmediate as nextTurnOfLoop } from "node:timers/promises";
import { MS_PER_SECOND } from "@boros/kernel";
import { PROCESS_LIST_TIMEOUT_MS } from "../constants.ts";

const LONGER_THAN_A_LOOK_MAY_TAKE_MS = PROCESS_LIST_TIMEOUT_MS + MS_PER_SECOND;

export async function holdUpLoopOnceLookBegan(): Promise<void> {
  await nextTurnOfLoop();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LONGER_THAN_A_LOOK_MAY_TAKE_MS);
}

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

export const DIES_AT_VARIABLE = "BOROS_TEST_DIES_AT_DISK_CALL";
export const DIES_WITH_ITS_GROUP_VARIABLE = "BOROS_TEST_DIES_WITH_ITS_GROUP";
const PID_THAT_NAMES_OWN_GROUP = 0;
export type DeathAtDiskCall = `${"before" | "after"} ${number}`;

const death = process.env[DIES_AT_VARIABLE];
let calls = 0;

function dieIfDue(when: "before" | "after"): void {
  if (death !== `${when} ${calls}`) return;
  const diesWithItsGroup = process.env[DIES_WITH_ITS_GROUP_VARIABLE] !== undefined;
  process.kill(diesWithItsGroup ? PID_THAT_NAMES_OWN_GROUP : process.pid, "SIGKILL");
}

function dyingAt<Given extends unknown[]>(call: (...given: Given) => void): (...given: Given) => void {
  return (...given) => {
    calls += 1;
    dieIfDue("before");
    call(...given);
    dieIfDue("after");
  };
}

if (death !== undefined) {
  fs.renameSync = dyingAt(fs.renameSync);
  fs.rmSync = dyingAt(fs.rmSync);
  syncBuiltinESMExports();
}

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync, StatementSync } from "node:sqlite";

export const DIES_AT_VARIABLE = "BOROS_TEST_DIES_AT_DISK_CALL";
export const DIES_WITH_ITS_GROUP_VARIABLE = "BOROS_TEST_DIES_WITH_ITS_GROUP";
const PID_THAT_NAMES_OWN_GROUP = 0;
type When = "before" | "after";
export type DeathAtDiskCall = `${When} ${number}` | `${When} any ${number}`;

const death = process.env[DIES_AT_VARIABLE];
let renamesAndRemovals = 0;
let calls = 0;

function dieIfDue(...due: DeathAtDiskCall[]): void {
  if (!due.some((moment) => moment === death)) return;
  const diesWithItsGroup = process.env[DIES_WITH_ITS_GROUP_VARIABLE] !== undefined;
  process.kill(diesWithItsGroup ? PID_THAT_NAMES_OWN_GROUP : process.pid, "SIGKILL");
}

function dyingAt<This, Given extends unknown[], Answer>(
  call: (this: This, ...given: Given) => Answer,
  isRenameOrRemoval = false,
): (this: This, ...given: Given) => Answer {
  return function (...given) {
    calls += 1;
    const ofAny = calls;
    if (isRenameOrRemoval) renamesAndRemovals += 1;
    const ofRenames = isRenameOrRemoval ? renamesAndRemovals : Number.NaN;
    dieIfDue(`before ${ofRenames}`, `before any ${ofAny}`);
    const answer = call.apply(this, given);
    dieIfDue(`after ${ofRenames}`, `after any ${ofAny}`);
    return answer;
  };
}

function isAppendLikeMarksOfMutation(options: fs.WriteFileOptions | undefined): boolean {
  return typeof options === "object" && options?.flag === "a";
}

if (death !== undefined) {
  fs.renameSync = dyingAt(fs.renameSync, true);
  fs.rmSync = dyingAt(fs.rmSync, true);
  fs.linkSync = dyingAt(fs.linkSync);
  fs.fsyncSync = dyingAt(fs.fsyncSync);
  const write = fs.writeFileSync;
  const writeOrDie = dyingAt(write);
  fs.writeFileSync = (file, data, options) =>
    (isAppendLikeMarksOfMutation(options) ? write : writeOrDie)(file, data, options);
  fs.promises.rm = dyingAt(fs.promises.rm);
  Object.assign(fs, { writeSync: dyingAt(fs.writeSync) });
  syncBuiltinESMExports();
  const execute = DatabaseSync.prototype.exec;
  const executeOrDie = dyingAt(execute);
  DatabaseSync.prototype.exec = function (statement) {
    const isOfTablesMadeInMemory = !statement.startsWith("pragma");
    return (isOfTablesMadeInMemory ? execute : executeOrDie).call(this, statement);
  };
  Object.assign(StatementSync.prototype, { run: dyingAt(StatementSync.prototype.run) });
}

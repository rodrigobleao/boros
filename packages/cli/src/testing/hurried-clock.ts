import { MS_PER_MINUTE } from "@boros/kernel";

const readClockOfMachine = Date.now;
let timesAsked = 0;

Date.now = () => {
  timesAsked += 1;
  return readClockOfMachine() + timesAsked * MS_PER_MINUTE;
};

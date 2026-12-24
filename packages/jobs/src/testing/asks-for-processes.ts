import { membersOf, ownStart } from "../process-table.ts";

ownStart();
const members = await membersOf(process.pid);
process.exit(members.some(({ pid }) => pid === process.pid) ? 0 : 1);

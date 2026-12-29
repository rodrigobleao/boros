import type { CheckOnTrunkKeeper } from "../gates/remote-checks.ts";
import { type CheckOnTrunk, CheckOnTrunkSchema, type NameOfCheckOnTrunk } from "../merge/check-on-trunk.ts";
import type { Origin } from "../ports.ts";

function isCheckOfProject(check: CheckOnTrunk, { organization, project }: Origin): boolean {
  return check.organization === organization && check.project === project;
}

function readCheckOnTrunk(check: CheckOnTrunk): CheckOnTrunk[] {
  const parsed = CheckOnTrunkSchema.safeParse(check);
  return parsed.success ? [parsed.data] : [];
}

export function keepChecksOnTrunkIn(tables: { checksOnTrunk: readonly CheckOnTrunk[] }): CheckOnTrunkKeeper {
  const isRecordOf = (known: CheckOnTrunk, check: Origin & NameOfCheckOnTrunk) =>
    isCheckOfProject(known, check) && known.trunk === check.trunk && known.gate === check.gate;
  return {
    checksOnTrunkOf: (origin) =>
      tables.checksOnTrunk.filter((check) => isCheckOfProject(check, origin)).flatMap(readCheckOnTrunk),
    keepCheckOnTrunk: (check) => {
      const isKnown = tables.checksOnTrunk.some((known) => isRecordOf(known, check));
      tables.checksOnTrunk = isKnown
        ? tables.checksOnTrunk.map((known) => (isRecordOf(known, check) ? check : known))
        : [...tables.checksOnTrunk, check];
    },
  };
}

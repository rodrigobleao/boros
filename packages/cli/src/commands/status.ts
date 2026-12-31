import {
  type Application,
  describeRedTrunkToOwner,
  leaveOutTroublesOfRedTrunks,
  leaveOutTroublesOfStops,
  listStandingQueueStops,
  listTroublesToShow,
  listWhatWaitsInEveryProject,
  type ProjectConfig,
  standingOf,
} from "@boros/application";
import { HOURS_PER_DAY } from "@boros/kernel";
import { DEFAULT_SUMMARY_DAYS } from "../constants.ts";
import { describeCountOfOpenTroubles, listLinesOfOpenTroubles } from "../reports/open-troubles-shown.ts";
import { listRedTrunksOfEveryProject } from "../reports/overview-red-trunk.ts";
import { listLinesOfOtherWaits, listLinesOfStoppedQueues } from "../reports/waiting-for-owner.ts";
import { overview } from "./commands.ts";

export async function listLinesOfProjectStatus(app: Application, project: ProjectConfig): Promise<string[]> {
  const { underWay, merged } = await standingOf(app, project, DEFAULT_SUMMARY_DAYS);
  const hours = DEFAULT_SUMMARY_DAYS * HOURS_PER_DAY;
  const stops = await listStandingQueueStops(app);
  const waiting = await listWhatWaitsInEveryProject(app);
  const redTrunks = await listRedTrunksOfEveryProject(app);
  const troubles = await listTroublesToShow(app);
  const troublesOfNoOtherLine = leaveOutTroublesOfRedTrunks(
    leaveOutTroublesOfStops(troubles, stops),
    redTrunks,
  );
  return [
    `${underWay} under way, ${merged} merged in the last ${hours} hours${describeCountOfOpenTroubles(troubles)}`,
    ...listLinesOfStoppedQueues(waiting, stops),
    ...redTrunks.map(describeRedTrunkToOwner),
    ...listLinesOfOtherWaits(waiting),
    ...(await overview(app)),
    ...listLinesOfOpenTroubles(troublesOfNoOtherLine),
  ];
}

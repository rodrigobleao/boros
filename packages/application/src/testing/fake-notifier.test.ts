import { ProjectConfigSchema } from "../project/project.ts";
import { FakeWorld, TEST_PROJECT } from "./fakes.ts";
import { MERGED_NOTICE, PARKED_NOTICE } from "./notices.ts";
import { describeNotifier } from "./notifier-contract.ts";

describeNotifier("the world in memory", () => {
  const world = new FakeWorld();
  const refused = () => {
    throw new Error("The target refuses the notice.");
  };
  return {
    notifier: world,
    project: TEST_PROJECT,
    silent: ProjectConfigSchema.parse({
      id: "quiet",
      organization: "acme",
      repository: "/repositories/quiet.git",
    }),
    notices: { merged: MERGED_NOTICE, parked: PARKED_NOTICE },
    toldOfNoStream: true,
    delivered: () => [
      ...world.noticesOfQueueStops.map(({ id, kind }) => ({ id, kind })),
      ...world.noticesOfDrains.map(({ id, kind }) => ({ id, kind })),
      ...world.notices.map(({ id, ending }) => ({ id, ending })),
    ],
    refuse: () => {
      world.onNotice = refused;
      world.onNoticeOfQueueStop = refused;
      world.onNoticeOfDrain = refused;
    },
    away: () => {
      const unreachable = () => {
        throw new Error("The target cannot be reached.");
      };
      world.onNotice = unreachable;
      world.onNoticeOfQueueStop = unreachable;
      world.onNoticeOfDrain = unreachable;
    },
    restore: () => {
      world.onNotice = () => {};
      world.onNoticeOfQueueStop = () => {};
      world.onNoticeOfDrain = () => {};
    },
  };
});

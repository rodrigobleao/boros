import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { quotasOf } from "../reports/quota.ts";
import { askForWork, WorkRequestSchema, workUntilTold } from "../service/front.ts";
import { ana } from "../testing/divided.ts";
import { TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

describe("a trouble that boros looks at again while it works", () => {
  it("lasts until it is told to be over, and one that only the next boros looks at is of something that ended", async () => {
    const troubles = new RecordedTroubles();
    const project = ProjectConfigSchema.parse({ ...TEST_PROJECT, codeMap: "builtin" });
    const app = testApplication({ project, troubles });
    await askForWork(
      app,
      { ...ana, project },
      WorkRequestSchema.parse({ intent: "Sell books.", stream: "sell-books" }),
    );
    await workUntilTold(app, { before: () => {}, wait: () => false });
    await quotasOf(app);

    const kinds = [...troubles.kindOfEachSubject].filter(([about]) => !/ left by the /.test(about));
    expect(Object.fromEntries(kinds)).toEqual({
      "the answers of the forge about the checks of the project shop": "lasting",
      "the disk": "lasting",
      "the log of the stream sell-books": "lasting",
      "the map of the project shop": "lasting",
      "the model that the runtime fake uses for a route that names none": "lasting",
      "the notice of the drain of the installation": "lasting",
      "the notice of the drain of the project shop": "lasting",
      "the notice of the queue of the project shop": "lasting",
      "the processes left by all the work that ended": "ended",
      "the queue of the project shop": "lasting",
      "the quota of fake": "lasting",
      "the runtime fake": "lasting",
      "the work": "lasting",
    });
  });
});

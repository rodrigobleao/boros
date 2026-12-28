import { ProjectConfigSchema } from "../project/project.ts";
import { TEST_PROJECT } from "./projects.ts";
import { FakeRecords } from "./records.ts";
import { describeChangeRecords } from "./records-contract.ts";

describeChangeRecords("the records in memory", () => {
  const records = new FakeRecords();
  return {
    records,
    project: ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
      pullRequests: { repository: "acme/shop" },
    }),
    // The forge in memory needs no commit at a remote before it records one.
    pushed: () => {},
    held: () =>
      [...records.held].map(([stream, record]) => ({
        place: records.placeOf(stream),
        head: record.head,
        title: record.title,
        open: !records.closed.has(stream),
      })),
  };
});

import { defectIssueTextOf } from "../defect-issue.ts";
import { ProjectConfigSchema } from "../project.ts";
import { FakeDefectIssues } from "./defect-issues.ts";
import { describeDefectIssues } from "./defect-issues-contract.ts";
import { TEST_PROJECT } from "./projects.ts";

describeDefectIssues("the issues in memory", () => {
  const defectIssues = new FakeDefectIssues();
  return {
    defectIssues,
    project: ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
      issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
    }),
    projectWithoutIssues: TEST_PROJECT,
    held: () =>
      [...defectIssues.held.values()].map((defects) => {
        const { title, body } = defectIssueTextOf(defects);
        return { place: FakeDefectIssues.placeOf(defects.stream), title, text: body, labels: [] };
      }),
    refuse: () => {
      defectIssues.onOpen = () => {
        throw new Error("The forge refuses the issue.");
      };
    },
    restore: () => {
      defectIssues.onOpen = () => {};
    },
  };
});

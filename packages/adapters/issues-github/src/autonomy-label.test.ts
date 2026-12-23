import { afterEach, describe, expect, it } from "vitest";
import { GitHubIssues } from "./github-issues.ts";
import { REPOSITORY, stages } from "./testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

describe("the label by which an issue names a tier", () => {
  it.each([
    ["the label as it is written", ["boros", "autonomy:T3"], "T3"],
    ["the label before the one of the project", ["autonomy:T0", "boros"], "T0"],
    ["letters of any case, and spaces around the tier", ["boros", " Autonomy: t1 "], "T1"],
    [
      "the lowest tier when several labels name one",
      ["autonomy:T3", "boros", "autonomy:T1", "autonomy:T2"],
      "T1",
    ],
    ["the lowest tier in whatever order", ["autonomy:T2", "boros", "autonomy:T3"], "T2"],
    ["the label that names a tier beside one that names none", ["boros", "autonomy:T9", "autonomy:T2"], "T2"],
  ] as const)(
    "say up to which tier their change enters the trunk by itself, by a second label: %s",
    async (_what, labels, autonomy) => {
      const { github, project } = await stage.open();
      github.open(REPOSITORY, { labels: [...labels] });
      const [request] = await new GitHubIssues({ api: github.url }).waiting(project);

      expect(request).toStrictEqual({
        stream: "issue-1",
        command: "issue-1-d21b2cdf12b74c75",
        by: "ana",
        title: "Sell books",
        body: "",
        autonomy,
        askedIn: { address: `https://github.com/${REPOSITORY}/issues/1`, number: 1 },
      });
    },
  );

  it.each([
    ["no second label", []],
    ["a label that names a tier that there is not", ["autonomy:T4"]],
    ["a label that names no tier", ["autonomy:"]],
    ["a label without what starts it", ["autonomy", "T3", "autonomyT3"]],
    ["a label that only ends like it", ["no-autonomy:T3"]],
    ["a label of another word as long, with a tier after it", ["priority:T3"]],
    ["a label with more after the tier", ["autonomy:T3x"]],
  ])("name no tier, and are requests all the same, with %s", async (_what, labels) => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { labels: ["boros", ...labels] });
    const waiting = await new GitHubIssues({ api: github.url }).waiting(project);

    expect(waiting.map((request) => request.stream)).toEqual(["issue-1"]);
    expect(waiting[0]?.autonomy).toBeUndefined();
  });

  it("is told up to which tier its change enters the trunk by itself, when a label of it said so", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { labels: ["boros", "autonomy:t3"] });
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    await issues.acknowledge(project, request);

    expect(github.issuesOf(REPOSITORY)[0]?.comments).toEqual([
      [
        "boros took this issue as the stream `issue-1`. It read the title, the text and the labels as they were then, and reads nothing that is written here later. The label `autonomy:T3` lets a change of up to T3 into the trunk by itself. How the work ends is said here.",
        "",
        "<!-- boros:taken -->",
      ].join("\n"),
    ]);
  });
});

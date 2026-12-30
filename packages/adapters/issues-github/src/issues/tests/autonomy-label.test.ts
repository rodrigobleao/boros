import type { Troubles } from "@boros/application";
import { afterEach, describe, expect, it } from "vitest";
import { REPOSITORY, stages } from "../../testing/shop.ts";
import { GitHubIssues } from "../github-issues.ts";

const stage = stages();
afterEach(() => stage.close());

/** The subject under which the issues of the shop tell what is wrong with them. */
const ABOUT = "the issues of the project shop";

/** Troubles that write down every telling, as it was told. */
function recording(): Troubles & { readonly told: [string, readonly string[]][] } {
  const told: [string, readonly string[]][] = [];
  return { told, tell: ({ about }, wrong) => told.push([about, [...wrong]]) };
}

/** What is told of a label of the first issue that names no tier. */
const heldBy = (label: string, issue = 1) =>
  `The issue ${issue} of ${REPOSITORY} carries the label \`${label}\`, which names no tier, and is held at T0: nothing of its change enters the trunk by itself.`;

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
  ] as const)(
    "say up to which tier their change enters the trunk by itself, by a second label: %s",
    async (_what, labels, autonomy) => {
      const { github, project } = await stage.open();
      github.open(REPOSITORY, { labels: [...labels] });
      const troubles = recording();
      const [request] = await new GitHubIssues({ api: github.url, troubles }).waiting(project);

      expect(request).toStrictEqual({
        stream: "issue-1",
        number: 1,
        command: "issue-1-d21b2cdf12b74c75",
        by: "ana",
        title: "Sell books",
        body: "",
        autonomy,
        askedIn: { address: `https://github.com/${REPOSITORY}/issues/1`, number: 1 },
      });
      expect(troubles.told).toEqual([[ABOUT, []]]);
    },
  );

  it.each([
    ["no second label", []],
    ["a label without what starts it", ["autonomy", "T3", "autonomyT3"]],
    ["a label that only ends like it", ["no-autonomy:T3"]],
    ["a label of another word as long, with a tier after it", ["priority:T3"]],
  ])("name no tier, and are requests all the same, with %s", async (_what, labels) => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { labels: ["boros", ...labels] });
    const troubles = recording();
    const waiting = await new GitHubIssues({ api: github.url, troubles }).waiting(project);

    expect(waiting.map((request) => request.stream)).toEqual(["issue-1"]);
    expect(waiting[0]?.autonomy).toBeUndefined();
    expect(troubles.told).toEqual([[ABOUT, []]]);
  });

  it.each([
    ["a letter where the number of the tier is", ["autonomy:TI"], ["autonomy:TI"]],
    ["a space inside the tier", ["autonomy: T 1"], ["autonomy: T 1"]],
    ["a tier that there is not", ["autonomy:T4"], ["autonomy:T4"]],
    ["nothing after what starts it", ["autonomy:"], ["autonomy:"]],
    ["more after the tier", ["autonomy:T3x"], ["autonomy:T3x"]],
    ["letters of any case and spaces, told as written", [" Autonomy: TI "], [" Autonomy: TI "]],
    ["beside one that names a tier", ["autonomy:T9", "autonomy:T2"], ["autonomy:T9"]],
    ["several of them", ["autonomy:T3", "autonomy:x", "autonomy:T5"], ["autonomy:x", "autonomy:T5"]],
  ])(
    "are held at T0, the lowest autonomy, by a label that starts like it and names no tier: %s",
    async (_what, labels, misspelt) => {
      const { github, project } = await stage.open();
      github.open(REPOSITORY, { labels: ["boros", ...labels] });
      const troubles = recording();
      const waiting = await new GitHubIssues({ api: github.url, troubles }).waiting(project);

      expect(waiting.map((request) => request.stream)).toEqual(["issue-1"]);
      expect(waiting[0]?.autonomy).toBe("T0");
      expect(troubles.told).toEqual([[ABOUT, misspelt.map((label) => heldBy(label))]]);
    },
  );

  it("tell each label that names no tier at every reading, and nothing once it is put right", async () => {
    const { github, project } = await stage.open();
    const wrong = github.open(REPOSITORY, { labels: ["boros", "autonomy:TI"] });
    github.open(REPOSITORY, { labels: ["boros", "autonomy:T2"] });
    github.open(REPOSITORY, { labels: ["boros", "autonomy:T7"] });
    const troubles = recording();
    const issues = new GitHubIssues({ api: github.url, troubles });
    await issues.waiting(project);
    await issues.waiting(project);
    wrong.labels = ["boros", "autonomy:T1"];
    const waiting = await issues.waiting(project);

    const told = [heldBy("autonomy:T7", 3), heldBy("autonomy:TI", 1)];
    expect(troubles.told).toEqual([
      [ABOUT, told],
      [ABOUT, told],
      [ABOUT, [heldBy("autonomy:T7", 3)]],
    ]);
    expect(waiting.map((request) => request.autonomy)).toEqual(["T1", "T2", "T0"]);
  });

  it("tell an issue that two pages list once", async () => {
    const { github, project } = await stage.open();
    const listed = {
      number: 1,
      state: "open",
      title: "Sell books",
      user: { login: "ana" },
      labels: [{ name: "boros" }, { name: "autonomy:TI" }],
    };
    github.answer = () => ({ status: 200, body: [listed] });
    const troubles = recording();
    await new GitHubIssues({ api: github.url, troubles, pageSize: 1, maxPages: 2 }).waiting(project);

    expect(troubles.told).toEqual([[ABOUT, [heldBy("autonomy:TI")]]]);
  });

  it("tell nothing of a label that names no tier on an issue that is no request", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { user: "mallory", labels: ["boros", "autonomy:TI"] });
    github.open(REPOSITORY, { pullRequest: true, labels: ["boros", "autonomy:TI"] });
    github.filters = false;
    github.open(REPOSITORY, { labels: ["autonomy:TI"] });
    const troubles = recording();

    expect(await new GitHubIssues({ api: github.url, troubles }).waiting(project)).toEqual([]);
    expect(troubles.told).toEqual([[ABOUT, []]]);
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
        "boros took this issue as the stream `issue-1`. It read the title, the text, the labels and the comments of whoever may ask for work, as they were then, and reads nothing that is written here later. The label `autonomy:T3` lets a change of up to T3 into the trunk by itself. How the work ends is said here.",
        "",
        "<!-- boros:taken -->",
      ].join("\n"),
    ]);
  });

  it("is told that its change is held at T0, when a label of it named no tier", async () => {
    const { github, project } = await stage.open();
    github.open(REPOSITORY, { labels: ["boros", "autonomy:TI"] });
    const issues = new GitHubIssues({ api: github.url });
    const [request] = await issues.waiting(project);
    if (!request) throw new Error("The issue does not wait.");
    await issues.acknowledge(project, request);

    expect(github.issuesOf(REPOSITORY)[0]?.comments[0]).toContain(
      "The label `autonomy:T0` lets a change of up to T0 into the trunk by itself.",
    );
  });
});

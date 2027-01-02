import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../../testing/fakes.ts";
import {
  type IssuesUnderReading,
  issuesUnderReading,
  pointShown,
  proofInTest,
  worthDoing,
} from "../../testing/readings-of-issues.ts";
import { orderOpenIssues } from "../issues-order.ts";

async function issueRead(answerAt: (trunk: string) => unknown): Promise<IssuesUnderReading> {
  const under = issuesUnderReading();
  under.openIssues.open(under.project, { labels: ["boros"] });
  under.answerWith({ 1: answerAt(under.app.world.trunk) });
  expect(await under.read()).toEqual({ problems: [] });
  return under;
}

const orderOf = ({ app, project }: IssuesUnderReading) => orderOpenIssues(app, project);

describe("the order of the open issues", () => {
  it.each([
    ["needs_decision", { question: "Which?", choices: ["Books", "Maps"], wouldChoose: "Books" }],
    ["done", { points: [pointShown()] }],
    ["out_of_date", { changed: "So.", proof: { kind: "file", ...proofInTest() } }],
  ])("keeps out an issue whose answer leaves nothing to carry out: %s", async (kind, told) => {
    const under = await issueRead((commit) => ({ kind, commit, ...told }));
    const { order, keptOut } = await orderOf(under);
    expect(order).toEqual([]);
    expect(keptOut).toMatchObject([{ number: 1, why: [{ kind: "no_work_to_do", said: kind }] }]);
  });

  it("is not made, and says why, when the forge or the trunk could not be read", async () => {
    const under = await issueRead(() => worthDoing({ files: [] }));
    under.openIssues.onList = () => {
      throw new Error("GitHub is away.");
    };
    expect(await orderOf(under)).toEqual({
      state: { kind: "not_made", why: "GitHub is away." },
      order: [],
      keptOut: [],
      troubles: [],
      weights: TEST_POLICY.issueOrder,
    });
  });
});

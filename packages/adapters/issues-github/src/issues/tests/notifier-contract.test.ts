import { NoticeSchema, type WaitingRequest } from "@boros/application";
import { type Delivery, describeNotifier, QUEUE_STOP_NOTICE } from "@boros/application/testing";
import { afterEach } from "vitest";
import { noticeOf, REPOSITORY, shopWith, stages } from "../../testing/shop.ts";
import { GitHubIssues } from "../github-issues.ts";

const stage = stages();
afterEach(() => stage.close());

/** The mark that ends the comment of how a stream ended. The one of an issue that was taken names no notice. */
const OVER_MARK = /<!-- boros:(\S+) (\S+) -->/;

/** The request that the issue of ana numbered `number` is, as the adapter read it. */
function requestOf(requests: readonly WaitingRequest[], number: number): WaitingRequest {
  const request = requests[number - 1];
  if (!request) throw new Error(`The issue ${number} does not wait.`);
  return request;
}

describeNotifier("the issues of a repository of GitHub", async () => {
  const { github, helper, project } = await stage.open();
  // One issue for each notice, so that closing the issue of the merged stream leaves the other open.
  github.open(REPOSITORY);
  github.open(REPOSITORY);
  // Short, so that a call that GitHub never answers is given up within the case.
  const issues = new GitHubIssues({ api: github.url, timeoutMs: 100 });
  const requests = await issues.waiting(project);
  const merged = requestOf(requests, 1);
  const parked = requestOf(requests, 2);
  return {
    notifier: issues,
    project,
    silent: shopWith(helper.program, { issues: undefined }),
    notices: {
      merged: noticeOf({
        id: "effect-1",
        stream: merged.stream,
        openedBy: merged.command,
        ending: "merged",
        commit: "0123456789abcdef0123456789abcdef01234567",
      }),
      parked: noticeOf({
        id: "effect-2",
        stream: parked.stream,
        openedBy: parked.command,
        ending: "parked",
        reason: "attempts_exhausted",
        detail: "The gate tests failed.",
      }),
    },
    queueStop: { notice: QUEUE_STOP_NOTICE, isTold: false },
    delivered: () =>
      github.issuesOf(REPOSITORY).flatMap((issue) =>
        issue.comments.flatMap((comment): Delivery[] => {
          const mark = OVER_MARK.exec(comment);
          if (!mark) return [];
          return [{ id: mark[2] ?? "", ending: NoticeSchema.shape.ending.parse(mark[1]) }];
        }),
      ),
    refuse: () => {
      github.answer = () => ({ status: 503, body: { message: "Service Unavailable" } });
    },
    away: () => {
      github.answer = () => "silence";
    },
    restore: () => {
      github.answer = () => undefined;
    },
  };
});

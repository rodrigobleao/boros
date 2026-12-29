import { describeChangeRecords } from "@boros/application/testing";
import type { StreamId } from "@boros/kernel";
import { afterEach } from "vitest";
import { recording } from "../testing/recording.ts";
import { REPOSITORY, stages } from "../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

/**
 * The branch of the remote that holds what a stream offers, named here as `recording` names it. A
 * wrong name fails every case: the server opens no pull request from a branch that holds nothing.
 */
const branchOf = (stream: StreamId) => `boros/checks/${stream}`;

// GitHub opens a closed pull request again only when its branch moved forward, and the server sees no git:
// with a commit that follows only itself, a stream that goes on gets a new pull request beside the closed one.
describeChangeRecords("the pull requests of GitHub", async () => {
  const opened = await stage.open();
  const { github } = opened;
  return {
    ...recording(opened),
    pushed: (stream, commit) => github.pulls.put(REPOSITORY, branchOf(stream), commit),
    held: () =>
      github.pulls.of(REPOSITORY).map((pull) => ({
        place: { address: `https://github.com/${REPOSITORY}/pull/${pull.number}`, number: pull.number },
        head: pull.head,
        title: pull.title,
        open: pull.state === "open",
      })),
  };
});

import { IssuesFoundSchema, LookSchema, tellWhatIssuesCameTo } from "@boros/application";
import { TEST_PROJECT, worthDoing } from "@boros/application/testing";
import { NO_USAGE } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Served, serve } from "../testing/served.ts";

const PATH = `/v1/projects/${TEST_PROJECT.id}/issues`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const COMMANDS_TERMINAL = "\u001b[2JBooks are sold at a wrong price.";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const REQUEST_TOO_LONG = { chars: 8_001, limit: 8_000 };

async function recordIssuesThatWereRead(): Promise<void> {
  const issue = {
    number: 4,
    title: "Sell books",
    changedAt: 1,
    digest: "a-mark",
    answer: worthDoing({ worth: COMMANDS_TERMINAL }),
  };
  const answer = worthDoing({ request: undefined, requestTooLong: REQUEST_TOO_LONG });
  const issues = [issue, { ...issue, number: 5, answer }];
  const look = LookSchema.parse({
    run: "propose-issues-2000-1",
    organization: TEST_PROJECT.organization,
    project: TEST_PROJECT.id,
    recordedAt: served.app.clock.now(),
    usage: NO_USAGE,
    ending: "answered",
    opened: [],
    issues: { kind: "read", round: "issues-2000", commit: COMMIT, issues },
  });
  await served.app.store.transaction((tx) => tx.recordLook(look));
}

describe("what was found of the open issues, as the API answers it", () => {
  it("is what the command shows, whole, and reading it asks no agent, opens nothing and gives no work", async () => {
    await recordIssuesThatWereRead();
    const response = await served.call("ana", "GET", PATH);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual(JSON.parse(JSON.stringify(await tellWhatIssuesCameTo(served.app, TEST_PROJECT))));
    const { forge, issues } = IssuesFoundSchema.parse(body);
    expect(forge).toEqual({ kind: "not_asked" });
    expect(issues).toMatchObject([
      { number: 4, commit: COMMIT, answer: { kind: "worth_doing", worth: COMMANDS_TERMINAL } },
      { number: 5, answer: { kind: "worth_doing", requestTooLong: REQUEST_TOO_LONG } },
    ]);
    expect(served.woken()).toBe(0);
    expect(served.app.world.requests).toEqual([]);
    expect(await served.app.store.transaction((tx) => tx.streams())).toEqual([]);
  });

  it("is refused without a token, and nothing can be sent to it", async () => {
    expect((await served.call(undefined, "GET", PATH)).status).toBe(401);
    expect((await served.call("ana", "POST", PATH, {})).status).toBe(405);
    expect(served.woken()).toBe(0);
  });
});

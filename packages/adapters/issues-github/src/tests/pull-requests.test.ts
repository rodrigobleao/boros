import { ForgeGaveNoAnswer, type ProjectConfig } from "@boros/application";
import { afterEach, describe, expect, it } from "vitest";
import { GitHubPullRequests } from "../pull-requests.ts";
import { BRANCH, COMMIT, LATER, PULLS, recording, recordOf } from "../testing/recording.ts";
import { saidBy, timedOut } from "../testing/runtime.ts";
import { REPOSITORY, stages } from "../testing/shop.ts";

/** Where GitHub says that a pull request is seen: the address of its page, and its number. */
const seenAt = (number: number) => ({ address: `https://github.com/${REPOSITORY}/pull/${number}`, number });

const stage = stages();
afterEach(() => stage.close());

const OF_THE_BRANCH = `GET ${PULLS}?head=acme%3Aboros%2Fchecks%2Fbooks&state=all&sort=created&direction=desc&per_page=100&page=1`;

/** What GitHub lists of a pull request, as a test says it. */
function listed(number: number, state: string, ref: string, sha: string) {
  const html_url = `https://github.com/${REPOSITORY}/pull/${number}`;
  return { number, state, html_url, body: null, merged_at: null, head: { ref, sha } };
}

describe("the pull request that records a change", () => {
  it("is opened from the branch that holds the commit onto the trunk of the remote, and answers where it is", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);

    expect(await records.open(project, recordOf())).toStrictEqual(seenAt(1));
    expect(opened.github.asked()).toEqual([OF_THE_BRANCH, `POST ${PULLS}`]);
    expect(JSON.parse(opened.github.calls[1]?.body ?? "")).toEqual({
      title: "Sell books",
      head: BRANCH,
      base: "main",
      body: "What was asked:\n\n    Sell books",
    });
    expect(opened.github.pulls.of(REPOSITORY)).toEqual([
      {
        number: 1,
        title: "Sell books",
        body: "What was asked:\n\n    Sell books",
        head: BRANCH,
        base: "main",
        sha: COMMIT,
        state: "open",
        merged: false,
      },
    ]);
  });

  it("is one for a stream: asked again, the one that is open gets the title and the text of this asking", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    await records.open(project, recordOf());
    opened.github.calls.length = 0;
    opened.github.pulls.put(REPOSITORY, BRANCH, LATER);
    const again = recordOf({ commit: LATER, title: "Sell books and music", body: "With music." });

    expect(await records.open(project, again)).toStrictEqual(seenAt(1));
    expect(opened.github.asked()).toEqual([OF_THE_BRANCH, `PATCH ${PULLS}/1`]);
    expect(JSON.parse(opened.github.calls[1]?.body ?? "")).toEqual({
      title: "Sell books and music",
      body: "With music.",
    });
    expect(opened.github.pulls.of(REPOSITORY)).toMatchObject([
      { number: 1, title: "Sell books and music", body: "With music.", sha: LATER, state: "open" },
    ]);
  });

  it("is left as it is once its change is in: asked again for that commit, it answers where it is and writes nothing", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    await records.open(project, recordOf());
    const [pull] = opened.github.pulls.of(REPOSITORY);
    if (!pull) throw new Error("No pull request was opened.");
    opened.github.pulls.land(pull);
    opened.github.calls.length = 0;

    expect(await records.open(project, recordOf({ title: "Another title" }))).toStrictEqual(seenAt(1));
    expect(opened.github.asked()).toEqual([OF_THE_BRANCH]);
    expect(opened.github.pulls.of(REPOSITORY)).toMatchObject([
      { title: "Sell books", state: "closed", merged: true },
    ]);
  });

  it("fails with what GitHub said when nothing stands for the branch and the commit", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    await records.open(project, recordOf());
    const [pull] = opened.github.pulls.of(REPOSITORY);
    if (!pull) throw new Error("No pull request was opened.");
    opened.github.pulls.land(pull);

    // The pull request that is over was of this commit, and the record that is asked for is of another.
    await expect(records.open(project, recordOf({ commit: LATER }))).rejects.toThrow(
      new Error(
        `GitHub answered 422 to POST ${PULLS}: Validation Failed: No commits between main and ${BRANCH}`,
      ),
    );
    expect(opened.github.pulls.of(REPOSITORY)).toHaveLength(1);
  });

  it("fails with what GitHub said when the branch is not at the remote", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    const elsewhere = recordOf({ head: "boros/checks/music" });

    await expect(records.open(project, elsewhere)).rejects.toThrow(
      new Error(`GitHub answered 422 to POST ${PULLS}: Validation Failed`),
    );
    expect(opened.github.pulls.of(REPOSITORY)).toEqual([]);
  });

  it("takes no pull request of another branch for its own, whatever GitHub lists", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    await records.open(project, recordOf());
    opened.github.answer = (call) =>
      call.method === "GET"
        ? { status: 200, body: [listed(7, "open", "boros/checks/music", COMMIT)] }
        : undefined;

    await expect(records.open(project, recordOf())).rejects.toThrow(
      new Error(
        `GitHub answered 422 to POST ${PULLS}: Validation Failed: A pull request already exists for acme:${BRANCH}.`,
      ),
    );
    expect(opened.github.asked().filter((asked) => asked.startsWith("PATCH"))).toEqual([]);
  });

  it("brings the open one up to date, and not one of the same commit that is over", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    await records.open(project, recordOf());
    opened.github.answer = (call) =>
      call.method === "GET"
        ? { status: 200, body: [listed(9, "closed", BRANCH, COMMIT), listed(1, "open", BRANCH, COMMIT)] }
        : undefined;

    expect(await records.open(project, recordOf({ title: "Sell more books" }))).toStrictEqual(seenAt(1));
    expect(opened.github.pulls.of(REPOSITORY)).toMatchObject([{ number: 1, title: "Sell more books" }]);
  });

  it("fails with what GitHub said when it refuses a new one for a reason of its own", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    opened.github.answer = (call) =>
      call.method === "POST" ? { status: 403, body: { message: "Resource not accessible" } } : undefined;

    await expect(records.open(project, recordOf())).rejects.toThrow(
      new Error(`GitHub answered 403 to POST ${PULLS}: Resource not accessible`),
    );
    expect(opened.github.asked()).toEqual([OF_THE_BRANCH, `POST ${PULLS}`]);
  });

  it("is given up when GitHub does not answer in time", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    opened.github.answer = () => "silence";

    expect(await saidBy(records.open(project, recordOf()))).toBe(
      `GitHub gave no answer to ${OF_THE_BRANCH}: ${await timedOut()}`,
    );
    expect(opened.github.asked()).toEqual([OF_THE_BRANCH]);
  });

  it("fails when the answer to a new one is cut, and asked again finds the one that was opened", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    opened.github.cutsBodyOfAnswerTo = (call) => call.method === "POST";

    const opening = records.open(project, recordOf());
    await expect(opening).rejects.toBeInstanceOf(ForgeGaveNoAnswer);
    await expect(opening).rejects.toThrow(
      `GitHub answered 201 to POST ${PULLS}, and the answer could not be read: `,
    );
    expect(await records.open(project, recordOf())).toStrictEqual(seenAt(1));
    expect(opened.github.pulls.of(REPOSITORY)).toHaveLength(1);
    expect(opened.github.asked().filter((asked) => asked.startsWith("POST"))).toHaveLength(1);
  });

  it("is an error when GitHub answers a new one, or a changed one, with something that is none", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    opened.github.answer = (call) =>
      call.method === "POST" ? { status: 201, body: { number: 1 } } : undefined;
    await expect(records.open(project, recordOf())).rejects.toThrow(
      new Error(
        `GitHub answered POST ${PULLS} with something that is not the pull request it was asked for.`,
      ),
    );

    opened.github.answer = () => undefined;
    await records.open(project, recordOf());
    opened.github.answer = (call) => (call.method === "PATCH" ? { status: 200, body: {} } : undefined);
    await expect(records.open(project, recordOf())).rejects.toThrow(
      new Error(
        `GitHub answered PATCH ${PULLS}/1 with something that is not the pull request it was asked for.`,
      ),
    );
  });
});

describe("the secret that opens the pull requests", () => {
  it("is asked of the credential program of the project each time, with two variables of the machine", async () => {
    const opened = await stage.open();
    const { github, helper } = opened;
    const { project } = recording(opened);
    const machine = { PATH: process.env["PATH"], HOME: "/home/of/the/test", SECRET: "kept" };
    const records = new GitHubPullRequests({ api: github.url, machine });
    await records.open(project, recordOf());
    await records.open(project, recordOf());

    expect(helper.times()).toBe(2);
    expect(helper.seen().home).toBe("/home/of/the/test");
    expect(github.calls[0]?.headers.authorization).toBe(`Bearer ${github.token}`);
  });

  it("is asked of nobody for a project that asks for no pull requests, or names no program", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    const { pullRequests: _none, ...plain } = project;
    const bare: ProjectConfig = { ...project, remote: undefined };

    await expect(records.open(plain, recordOf())).rejects.toThrow(
      new Error("The project shop asks for no pull requests."),
    );
    await expect(records.open(bare, recordOf())).rejects.toThrow(
      new Error("The project shop names no program that hands over the secret of github.com."),
    );
    expect(opened.helper.times()).toBe(0);
    expect(opened.github.calls).toEqual([]);
  });
});

import type { ChangeRecord } from "@boros/application";
import { CommandIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import { BRANCH, COMMIT, PULLS, recording, recordOf } from "../../testing/recording.ts";
import { REPOSITORY, type Stage, stages } from "../../testing/shop.ts";
import { commandOf } from "../names.ts";

const stage = stages();
afterEach(() => stage.close());

const TEXT = "What was asked:\n\n    Sell books";

describe("the line that closes the issue of a stream", () => {
  const issue = StreamIdSchema.parse("issue-12");
  const ofTheIssue = (repository: string) => recordOf({ stream: issue, openedBy: commandOf(repository, 12) });

  /** The text of the pull request that GitHub was asked to open for a record of a project. */
  async function bodyOf(opened: Stage, record: ChangeRecord, more: object = {}): Promise<unknown> {
    const { project, records } = recording(opened, more);
    await records.open(project, record);
    return opened.github.pulls.of(REPOSITORY)[0]?.body;
  }

  it("ends the text of a stream that the issue opened, so that GitHub links the two", async () => {
    const opened = await stage.open();

    expect(await bodyOf(opened, ofTheIssue(REPOSITORY))).toBe(`${TEXT}\n\nCloses #12`);
  });

  it.each([
    ["the issues", { issues: { repository: "Acme/Shop", label: "boros", authors: ["ana"] } }],
    ["the pull requests", { pullRequests: { repository: "Acme/Shop" } }],
  ])(
    "names the issue by its number alone when %s name the same repository in other letters",
    async (_which, more) => {
      const opened = await stage.open();
      const { project, records } = recording(opened, more);
      opened.github.pulls.put("Acme/Shop", BRANCH, COMMIT);
      await records.open(project, ofTheIssue(REPOSITORY));

      const made = opened.github.calls.find((call) => call.method === "POST");
      expect(JSON.parse(made?.body ?? "")).toMatchObject({
        body: `${TEXT}\n\nCloses #12`,
      });
    },
  );

  it("names the repository of the issue when the pull requests are in another", async () => {
    const opened = await stage.open();
    const issues = { repository: "acme/requests", label: "boros", authors: ["ana"] };

    expect(await bodyOf(opened, ofTheIssue("acme/requests"), { issues })).toBe(
      `${TEXT}\n\nCloses acme/requests#12`,
    );
  });

  it("is not written for a stream that only has the name of an issue", async () => {
    const opened = await stage.open();

    expect(await bodyOf(opened, recordOf({ stream: issue }))).toBe(TEXT);
  });

  it("is not written for a stream that no issue opened, or in a project that takes no issues", async () => {
    const first = await stage.open();
    expect(await bodyOf(first, recordOf({ openedBy: commandOf(REPOSITORY, 12) }))).toBe(TEXT);

    // Whatever the command that opened it is called: a stream that is not named after an issue has none.
    const nameless = CommandIdSchema.parse(commandOf(REPOSITORY, 12).replace("12", "undefined"));
    const other = await stage.open();
    expect(await bodyOf(other, recordOf({ openedBy: nameless }))).toBe(TEXT);

    const second = await stage.open();
    expect(await bodyOf(second, ofTheIssue(REPOSITORY), { issues: undefined })).toBe(TEXT);
  });
});

describe("the server that plays the pull requests of GitHub", () => {
  it("numbers them together with the issues, and lists the open ones of a branch unless asked for all", async () => {
    const opened = await stage.open();
    const { github } = opened;
    const { project, records } = recording(opened);
    github.open(REPOSITORY);
    await records.open(project, recordOf());
    const [pull] = github.pulls.of(REPOSITORY);
    if (!pull) throw new Error("No pull request was opened.");

    expect(pull.number).toBe(2);
    expect(github.open(REPOSITORY).number).toBe(3);
    const headers = { authorization: `Bearer ${github.token}` };
    const ofTheBranch = async (query: string) => {
      const answered = await fetch(`${github.url}${PULLS}?${query}`, { headers });
      return answered.json();
    };
    expect(await ofTheBranch(`head=acme:${BRANCH}`)).toMatchObject([{ number: 2, merged_at: null }]);
    expect(await ofTheBranch("head=acme:boros/checks/music")).toEqual([]);
    github.pulls.land(pull);
    expect(await ofTheBranch(`head=acme:${BRANCH}`)).toEqual([]);
    expect(await ofTheBranch("state=all")).toMatchObject([{ number: 2, state: "closed" }]);
    expect((await fetch(`${github.url}${PULLS}/9`, { method: "PATCH", headers })).status).toBe(404);
  });
});

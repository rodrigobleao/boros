import { afterEach, describe, expect, it } from "vitest";
import { BRANCH, COMMIT, LATER, PULLS, recording, recordOf } from "../testing/recording.ts";
import { REPOSITORY, type Stage, stages } from "../testing/shop.ts";

/** Where GitHub says that a pull request is seen: the address of its page, and its number. */
const seenAt = (number: number) => ({ address: `https://github.com/${REPOSITORY}/pull/${number}`, number });

const stage = stages();
afterEach(() => stage.close());

const OF_THE_BRANCH = `GET ${PULLS}?head=acme%3Aboros%2Fchecks%2Fbooks&state=all&sort=created&direction=desc&per_page=100&page=1`;

const WHY = "boros will not take this change into the trunk: it clashes with what the trunk holds now.";

const TEXT = "What was asked:\n\n    Sell books";

/** A stage whose shop has the record of `books` open, and nothing asked yet since. */
async function withOneOpen(): Promise<Stage & ReturnType<typeof recording>> {
  const opened = await stage.open();
  const recorded = recording(opened);
  await recorded.records.open(recorded.project, recordOf());
  opened.github.calls.length = 0;
  return { ...opened, ...recorded };
}

describe("the pull request of a stream that will not enter", () => {
  it("is closed, not merged and at its commit, with the sentence that says why after its text", async () => {
    const { github, project, records } = await withOneOpen();

    await records.close(project, BRANCH, WHY);

    expect(github.asked()).toEqual([OF_THE_BRANCH, `PATCH ${PULLS}/1`]);
    expect(github.pulls.of(REPOSITORY)).toMatchObject([
      { number: 1, body: `${TEXT}\n\n${WHY}`, sha: COMMIT, state: "closed", merged: false },
    ]);
  });

  it("is closed once: asked again, as after a crash, it writes nothing and the sentence is there once", async () => {
    const { github, project, records } = await withOneOpen();

    await records.close(project, BRANCH, WHY);
    await records.close(project, BRANCH, WHY);

    expect(github.asked()).toEqual([OF_THE_BRANCH, `PATCH ${PULLS}/1`, OF_THE_BRANCH]);
    expect(github.pulls.of(REPOSITORY)).toMatchObject([{ body: `${TEXT}\n\n${WHY}`, state: "closed" }]);
  });

  it("is closed in one call when GitHub did it and its answer was cut", async () => {
    const { github, project, records } = await withOneOpen();
    github.cutsBodyOfAnswerTo = (call) => call.method === "PATCH";

    await records.close(project, BRANCH, WHY);

    expect(github.asked()).toEqual([OF_THE_BRANCH, `PATCH ${PULLS}/1`]);
    expect(github.pulls.of(REPOSITORY)).toMatchObject([{ body: `${TEXT}\n\n${WHY}`, state: "closed" }]);
  });

  it("says only why when it had no text", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);
    await records.open(project, recordOf({ body: "" }));

    await records.close(project, BRANCH, WHY);

    expect(opened.github.pulls.of(REPOSITORY)).toMatchObject([{ body: WHY, state: "closed" }]);
  });

  it("writes nothing when none was opened, or the only one entered", async () => {
    const opened = await stage.open();
    const { project, records } = recording(opened);

    await records.close(project, BRANCH, WHY);
    expect(opened.github.asked()).toEqual([OF_THE_BRANCH]);

    await records.open(project, recordOf());
    const [pull] = opened.github.pulls.of(REPOSITORY);
    if (!pull) throw new Error("No pull request was opened.");
    opened.github.pulls.land(pull);
    opened.github.calls.length = 0;
    await records.close(project, BRANCH, WHY);

    expect(opened.github.asked()).toEqual([OF_THE_BRANCH]);
    expect(opened.github.pulls.of(REPOSITORY)).toMatchObject([{ body: TEXT, state: "closed", merged: true }]);
  });

  it("fails with what GitHub said when it refuses the close", async () => {
    const { github, project, records } = await withOneOpen();
    github.answer = (call) =>
      call.method === "PATCH" ? { status: 403, body: { message: "Resource not accessible" } } : undefined;

    await expect(records.close(project, BRANCH, WHY)).rejects.toThrow(
      new Error(`GitHub answered 403 to PATCH ${PULLS}/1: Resource not accessible`),
    );
    expect(github.pulls.of(REPOSITORY)).toMatchObject([{ state: "open" }]);
  });

  it("is asked of no forge for a project that asks for no pull requests", async () => {
    const { github, project, records } = await withOneOpen();
    const { pullRequests: _none, ...plain } = project;

    await expect(records.close(plain, BRANCH, WHY)).rejects.toThrow(
      new Error("The project shop asks for no pull requests."),
    );
    expect(github.calls).toEqual([]);
  });
});

describe("the pull request of a stream that is taken up again after it was closed", () => {
  it("is the same one opened again at the same commit, with the text of this asking and not the sentence", async () => {
    const { github, project, records } = await withOneOpen();
    await records.close(project, BRANCH, WHY);
    github.calls.length = 0;

    expect(await records.open(project, recordOf({ body: "Again." }))).toStrictEqual(seenAt(1));
    expect(github.asked()).toEqual([OF_THE_BRANCH, `PATCH ${PULLS}/1`]);
    expect(JSON.parse(github.calls[1]?.body ?? "")).toEqual({
      state: "open",
      title: "Sell books",
      body: "Again.",
    });
    expect(github.pulls.of(REPOSITORY)).toMatchObject([{ number: 1, body: "Again.", state: "open" }]);
  });

  it("is the same one opened again when its branch only moved forward", async () => {
    const { github, project, records } = await withOneOpen();
    await records.close(project, BRANCH, WHY);
    github.pulls.put(REPOSITORY, BRANCH, LATER);
    github.pulls.follows = (_repository, commit, earlier) => commit === LATER && earlier === COMMIT;
    const again = recordOf({ commit: LATER, title: "Sell books and music", body: "With music." });

    expect(await records.open(project, again)).toStrictEqual(seenAt(1));
    expect(github.pulls.of(REPOSITORY)).toEqual([
      {
        number: 1,
        title: "Sell books and music",
        body: "With music.",
        head: BRANCH,
        base: "main",
        sha: LATER,
        state: "open",
        merged: false,
      },
    ]);
  });

  it("is a new one when its branch was pushed over, and the first stays closed as it was", async () => {
    const { github, project, records } = await withOneOpen();
    await records.close(project, BRANCH, WHY);
    github.pulls.put(REPOSITORY, BRANCH, LATER);
    github.calls.length = 0;

    expect(await records.open(project, recordOf({ commit: LATER, body: "Again." }))).toStrictEqual(seenAt(2));
    expect(github.asked()).toEqual([OF_THE_BRANCH, `PATCH ${PULLS}/1`, `POST ${PULLS}`]);
    expect(github.pulls.of(REPOSITORY)).toMatchObject([
      { number: 1, body: `${TEXT}\n\n${WHY}`, sha: COMMIT, state: "closed", merged: false },
      { number: 2, body: "Again.", sha: LATER, state: "open", merged: false },
    ]);
    // Asked again, the new one is brought up to date, and the first is left alone.
    await records.open(project, recordOf({ commit: LATER, body: "Once more." }));
    expect(github.pulls.of(REPOSITORY)).toMatchObject([
      { number: 1, state: "closed" },
      { number: 2, body: "Once more.", state: "open" },
    ]);
  });

  it("fails with what GitHub said when it refuses to open it again for a reason of its own", async () => {
    const { github, project, records } = await withOneOpen();
    await records.close(project, BRANCH, WHY);
    github.answer = (call) =>
      call.method === "PATCH" ? { status: 403, body: { message: "Resource not accessible" } } : undefined;
    github.calls.length = 0;

    await expect(records.open(project, recordOf())).rejects.toThrow(
      new Error(`GitHub answered 403 to PATCH ${PULLS}/1: Resource not accessible`),
    );
    expect(github.asked()).toEqual([OF_THE_BRANCH, `PATCH ${PULLS}/1`]);
  });

  it("is an error when GitHub answers the one opened again with something that is none", async () => {
    const { github, project, records } = await withOneOpen();
    await records.close(project, BRANCH, WHY);
    github.answer = (call) => (call.method === "PATCH" ? { status: 200, body: {} } : undefined);

    await expect(records.open(project, recordOf())).rejects.toThrow(
      new Error(
        `GitHub answered PATCH ${PULLS}/1 with something that is not the pull request it was asked for.`,
      ),
    );
  });

  it("is never one that entered: a stream offered again after that gets a new one", async () => {
    const { github, project, records } = await withOneOpen();
    const [pull] = github.pulls.of(REPOSITORY);
    if (!pull) throw new Error("No pull request was opened.");
    github.pulls.land(pull);
    // GitHub shows it as merged before the branch moves on.
    expect(github.pulls.of(REPOSITORY)).toMatchObject([{ merged: true }]);
    github.pulls.put(REPOSITORY, BRANCH, LATER);
    github.calls.length = 0;

    expect(await records.open(project, recordOf({ commit: LATER }))).toStrictEqual(seenAt(2));
    expect(github.asked()).toEqual([OF_THE_BRANCH, `POST ${PULLS}`]);
    expect(github.pulls.of(REPOSITORY)).toMatchObject([
      { number: 1, sha: COMMIT, state: "closed", merged: true },
      { number: 2, sha: LATER, state: "open", merged: false },
    ]);
  });
});

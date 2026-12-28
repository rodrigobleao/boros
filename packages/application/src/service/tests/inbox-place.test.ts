import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../../testing/inbox.ts";
import { FakeRecords } from "../../testing/records.ts";
import { historyOf, oneStep, plan } from "../../testing/requests.ts";
import { streamOf } from "../front.ts";
import { takeIn, type WaitingRequest } from "../inbox.ts";
import { placesOf } from "../label.ts";
import { runUntilIdle } from "../run.ts";

const ISSUE = { address: "https://github.com/acme/shop/issues/12", number: 12 };

const books = waitingRequest(1, "Sell books", "A model for a book.");

/** An application whose inbox holds the given requests for a project. */
function asked(project: typeof TEST_PROJECT, ...requests: WaitingRequest[]) {
  const inbox = new FakeInbox();
  inbox.ask(project, ...requests);
  return { inbox, app: testApplication({ inbox, project, records: new FakeRecords() }) };
}

/** What a stream is read as, as far as its places go. */
async function placesIn(app: TestApplication, id: WaitingRequest["stream"], project = TEST_PROJECT) {
  const reading = await streamOf(app, project, id);
  if (!reading) throw new Error(`The stream ${id} is not found.`);
  return placesOf(reading);
}

describe("where a request was asked, when the place that it waits in says so", () => {
  it("is in the first event of its stream as the place gave it, and in the reading of the stream", async () => {
    const { app, inbox } = asked(TEST_PROJECT, { ...books, askedIn: ISSUE });
    const intake = await takeIn(app, TEST_PROJECT);

    expect(intake).toEqual({ opened: [books.stream], problems: [] });
    expect((await historyOf(app, books.stream)).map((event) => event.body)).toStrictEqual([
      { type: "StreamOpened", intent: "Sell books\n\nA model for a book.", askedIn: ISSUE },
    ]);
    expect(await placesIn(app, books.stream)).toStrictEqual({ askedIn: ISSUE });
    expect(inbox.written).toEqual([books.stream]);
  });

  it("is in no event of a request whose place names none: the reading names no place", async () => {
    const { app } = asked(TEST_PROJECT, books);
    await takeIn(app, TEST_PROJECT);

    expect((await historyOf(app, books.stream)).map((event) => event.body)).toStrictEqual([
      { type: "StreamOpened", intent: "Sell books\n\nA model for a book." },
    ]);
    expect(await placesIn(app, books.stream)).toStrictEqual({});
  });

  it.each([
    ["an address that is none of the web", { address: "memory://issues/12", number: 12 }],
    ["a number that is none", { address: ISSUE.address, number: -1 }],
  ])("is left out when the place gives %s, and the request is taken all the same", async (_what, askedIn) => {
    const { app, inbox } = asked(TEST_PROJECT, { ...books, askedIn });
    const intake = await takeIn(app, TEST_PROJECT);

    expect(intake).toEqual({ opened: [books.stream], problems: [] });
    expect((await historyOf(app, books.stream)).map((event) => event.body)).toStrictEqual([
      { type: "StreamOpened", intent: "Sell books\n\nA model for a book." },
    ]);
    expect(inbox.written).toEqual([books.stream]);
  });

  it("is what the place said when the request was taken: read again with another address, nothing changes", async () => {
    const { app, inbox } = asked(TEST_PROJECT, { ...books, askedIn: ISSUE });
    await takeIn(app, TEST_PROJECT);
    inbox.ask(TEST_PROJECT, { ...books, askedIn: { address: "https://github.com/acme/moved/issues/3" } });
    await takeIn(app, TEST_PROJECT);

    expect(await historyOf(app, books.stream)).toHaveLength(1);
    expect(await placesIn(app, books.stream)).toStrictEqual({ askedIn: ISSUE });
  });

  it("stands beside where the record of its change is, once the stream has one", async () => {
    const recorded = ProjectConfigSchema.parse({
      ...TEST_PROJECT,
      remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
      pullRequests: { repository: "acme/shop" },
    });
    const { app } = asked(recorded, { ...books, askedIn: ISSUE });
    await takeIn(app, recorded);
    await runUntilIdle(app);

    expect(await placesIn(app, books.stream, recorded)).toStrictEqual({
      record: FakeRecords.placeOf(books.stream),
      askedIn: ISSUE,
    });
  });

  it("is not read from the name of a stream: one that is only named like an issue was asked nowhere", async () => {
    const app = testApplication({});
    const named = StreamIdSchema.parse("issue-12");
    await plan(app, named, oneStep);

    expect(await placesIn(app, named)).toStrictEqual({});
  });
});

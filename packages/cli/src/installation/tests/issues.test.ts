import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Notice,
  type NoticeOfNoStream,
  NoticeSchema,
  type Notifier,
  ProjectConfigSchema,
} from "@boros/application";
import { QUEUE_STOP_NOTICE, TEST_PROJECT } from "@boros/application/testing";
import { credentialProgram } from "@boros/issues-github/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFrom, GITHUB_API_VARIABLE, type Receiver, toEvery, withGitHub } from "../issues.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const notice: Notice = NoticeSchema.parse({
  id: "effect-1",
  organization: "acme",
  project: "shop",
  stream: "books",
  ending: "merged",
  sessions: 1,
  usage: {
    inputTokens: 1,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 1,
    costMicroUsd: 1,
    durationMs: 1,
    turns: 1,
  },
  at: 1_766_000_000_000,
});

/** A notifier that writes down what it was told, and fails with what a test gives it, while it is given. */
type Listening = Notifier & { readonly told: (Notice | NoticeOfNoStream)[]; failure: unknown };

function listening(failure?: unknown): Listening {
  const told: (Notice | NoticeOfNoStream)[] = [];
  const listener: Listening = {
    told,
    failure,
    announce: async (_project, heard) => {
      told.push(heard);
      if (listener.failure !== undefined) throw listener.failure;
    },
  };
  return listener;
}

/** A place where the end of a stream is told, under the name that a test gives it. */
function named(name: string, notifier: Notifier): Receiver {
  return { name, notifier };
}

describe("the address of the API of GitHub", () => {
  it("is the one of GitHub when the variable names none", () => {
    expect(apiFrom({})).toBe("https://api.github.com");
    expect(apiFrom({ [GITHUB_API_VARIABLE]: "" })).toBe("https://api.github.com");
    expect(GITHUB_API_VARIABLE).toBe("BOROS_GITHUB_API_URL");
  });

  it.each(["http://127.0.0.1:8080", "http://localhost:1", "http://[::1]:65535"])(
    "may be %s, an address of this machine, for a test that plays GitHub there",
    (address) => {
      expect(apiFrom({ [GITHUB_API_VARIABLE]: address })).toBe(address);
    },
  );

  it.each([
    "https://api.github.com",
    "https://github.example.com/api/v3",
    "http://127.0.0.1",
    "http://127.0.0.1:8080/",
    "http://127.0.0.1:8080/api",
    "http://127.0.0.1:8080@elsewhere.example",
    "http://127.0.0.1.elsewhere.example:8080",
    "http://elsewhere.example:8080",
    "https://127.0.0.1:8080",
    " http://127.0.0.1:8080",
  ])("is never %s: the secret of a project goes to GitHub, or stays on this machine", (address) => {
    expect(() => apiFrom({ [GITHUB_API_VARIABLE]: address })).toThrow(
      new Error(
        "The variable BOROS_GITHUB_API_URL takes an address of this machine and nothing else, as in http://127.0.0.1:8080: the secret of a project is sent there.",
      ),
    );
  });
});

describe("the end of a stream, told in more than one place", () => {
  it("is told in every one of them", async () => {
    const [chat, issues] = [listening(), listening()];
    await toEvery([named("the chat", chat), named("the issues", issues)]).announce(TEST_PROJECT, notice);

    expect(chat.told).toEqual([notice]);
    expect(issues.told).toEqual([notice]);
  });

  it("is told once in a chat that answered, however often a place that fails makes it be tried again", async () => {
    const [chat, issues] = [listening(), listening(new Error("GitHub is away."))];
    const every = toEvery([named("the chat", chat), named("the issues", issues)]);
    for (const _try of [1, 2, 3]) await expect(every.announce(TEST_PROJECT, notice)).rejects.toThrow();

    expect(chat.told).toEqual([notice]);
    expect(issues.told).toEqual([notice, notice, notice]);
  });

  it("is told at the next try only where it was not taken, and then forgotten: told again, it is a new delivery", async () => {
    const [chat, issues] = [listening(), listening(new Error("GitHub is away."))];
    const every = toEvery([named("the chat", chat), named("the issues", issues)]);
    await expect(every.announce(TEST_PROJECT, notice)).rejects.toThrow();
    issues.failure = undefined;
    await every.announce(TEST_PROJECT, notice);

    expect(chat.told).toEqual([notice]);
    expect(issues.told).toEqual([notice, notice]);

    await every.announce(TEST_PROJECT, notice);
    expect(chat.told).toEqual([notice, notice]);
    expect(issues.told).toEqual([notice, notice, notice]);
  });

  it("is kept apart from the end of another stream, which every place takes on its own", async () => {
    const other: Notice = NoticeSchema.parse({ ...notice, id: "effect-2", stream: "music" });
    const [chat, issues] = [listening(), listening(new Error("GitHub is away."))];
    const every = toEvery([named("the chat", chat), named("the issues", issues)]);
    await expect(every.announce(TEST_PROJECT, notice)).rejects.toThrow();
    await expect(every.announce(TEST_PROJECT, other)).rejects.toThrow();

    expect(chat.told).toEqual([notice, other]);
    expect(issues.told).toEqual([notice, other]);
  });

  it("is told in each of them as the end of a stream is when it is that a queue stopped, and at the next try only where it was not taken", async () => {
    const [chat, issues] = [listening(new Error("The chat is away.")), listening()];
    const every = toEvery([named("the chat", chat), named("the issues", issues)]);
    await expect(every.announce(TEST_PROJECT, QUEUE_STOP_NOTICE)).rejects.toThrow(
      new Error("The notice stop-1 was not taken everywhere. the chat failed with: The chat is away."),
    );
    chat.failure = undefined;
    await every.announce(TEST_PROJECT, QUEUE_STOP_NOTICE);
    expect(chat.told).toEqual([QUEUE_STOP_NOTICE, QUEUE_STOP_NOTICE]);
    expect(issues.told).toEqual([QUEUE_STOP_NOTICE]);
  });

  it("fails with the name of the place that did not take it, and what that place said", async () => {
    const [chat, issues] = [listening(), listening(new Error("GitHub is away."))];
    const every = toEvery([named("the chat", chat), named("the issues", issues)]);

    await expect(every.announce(TEST_PROJECT, notice)).rejects.toThrow(
      new Error("The notice effect-1 was not taken everywhere. the issues failed with: GitHub is away."),
    );
  });

  it("fails with the name of every place that did not take it, and not of the first only", async () => {
    const [chat, issues] = [listening("the chat is away"), listening(new Error("GitHub is away."))];
    const every = toEvery([named("the chat", chat), named("the issues", issues)]);

    await expect(every.announce(TEST_PROJECT, notice)).rejects.toThrow(
      new Error(
        "The notice effect-1 was not taken everywhere. the chat failed with: the chat is away And the issues failed with: GitHub is away.",
      ),
    );
  });
});

describe("the issues of GitHub, put together", () => {
  it("are listed with any label for whoever reads what is open", async () => {
    const folder = mkdtempSync(join(tmpdir(), "boros-issues-"));
    try {
      const helper = credentialProgram(folder, "a-secret");
      const project = ProjectConfigSchema.parse({
        ...TEST_PROJECT,
        remote: { url: "https://github.com/acme/shop.git", credentials: helper.program },
        issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
      });
      const issue = {
        number: 7,
        state: "open",
        title: "Sell books",
        user: { login: "ana" },
        labels: [],
        created_at: "2026-12-28T09:00:00Z",
        updated_at: "2026-12-28T09:00:00Z",
      };
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (address: string) => {
        asked.push(address);
        return new Response(JSON.stringify([issue]), { status: 200 });
      });
      const variables = { [GITHUB_API_VARIABLE]: "http://127.0.0.1:8080" };
      const { openIssues } = withGitHub(listening(), { tell: () => {} }, variables);
      const { issues } = await openIssues.listOpenIssues(project);
      expect(issues.map(({ number }) => number)).toEqual([7]);
      expect(asked).toEqual([
        "http://127.0.0.1:8080/repos/acme/shop/issues?state=open&sort=created&direction=asc&per_page=100&page=1",
      ]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("tell an issue that they read wrong among the troubles that they are given", async () => {
    const folder = mkdtempSync(join(tmpdir(), "boros-issues-"));
    try {
      const helper = credentialProgram(folder, "a-secret");
      const project = ProjectConfigSchema.parse({
        ...TEST_PROJECT,
        remote: { url: "https://github.com/acme/shop.git", credentials: helper.program },
        issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
      });
      const issue = {
        number: 7,
        state: "open",
        title: "Sell books",
        user: { login: "ana" },
        labels: [{ name: "boros" }, { name: "autonomy:TI" }],
      };
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify([issue]), { status: 200 }));
      const told: [string, readonly string[]][] = [];
      const { inbox } = withGitHub(
        listening(),
        { tell: ({ about }, wrong) => told.push([about, wrong]) },
        {},
      );
      const [request] = await inbox.waiting(project);

      expect(request?.autonomy).toBe("T0");
      expect(told).toEqual([
        [
          `the issues of the project ${project.id}`,
          [
            "The issue 7 of acme/shop carries the label `autonomy:TI`, which names no tier, and is held at T0: nothing of its change enters the trunk by itself.",
          ],
        ],
      ]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("name the receiver of notices and the issue of GitHub when neither took the end of its stream", async () => {
    const folder = mkdtempSync(join(tmpdir(), "boros-issues-"));
    try {
      const helper = credentialProgram(folder, "a-secret");
      const project = ProjectConfigSchema.parse({
        ...TEST_PROJECT,
        remote: { url: "https://github.com/acme/shop.git", credentials: helper.program },
        issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
      });
      const issue = {
        number: 7,
        state: "open",
        title: "Sell books",
        user: { login: "ana" },
        labels: [{ name: "boros" }],
      };
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify([issue]), { status: 200 }));
      const { inbox, notifier } = withGitHub(
        listening(new Error("The receiver is away.")),
        { tell: () => {} },
        {},
      );
      const [request] = await inbox.waiting(project);
      if (!request) throw new Error("The issue does not wait.");
      vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
      const ended: Notice = { ...notice, stream: request.stream, openedBy: request.command };

      await expect(notifier.announce(project, ended)).rejects.toThrow(
        new Error(
          "The notice effect-1 was not taken everywhere. the receiver of notices failed with: The receiver is away. And the issues of GitHub failed with: The issue 7 of acme/shop was not answered: GitHub answered 503 to GET /repos/acme/shop/issues/7/comments?per_page=100&page=1",
        ),
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

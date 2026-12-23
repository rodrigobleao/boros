import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Notice, NoticeSchema, type Notifier, ProjectConfigSchema } from "@boros/application";
import { TEST_PROJECT } from "@boros/application/testing";
import { credentialProgram } from "@boros/issues-github/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFrom, GITHUB_API_VARIABLE, toEvery, withGitHub } from "./issues.ts";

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

/** A notifier that writes down what it was told, and fails when a test says so. */
function listening(failure?: Error): Notifier & { readonly told: Notice[] } {
  const told: Notice[] = [];
  return {
    told,
    announce: async (_project, heard) => {
      told.push(heard);
      if (failure) throw failure;
    },
  };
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
    await toEvery([chat, issues]).announce(TEST_PROJECT, notice);

    expect(chat.told).toEqual([notice]);
    expect(issues.told).toEqual([notice]);
  });

  it("is told in the others when one of them fails, and then fails, to be tried again", async () => {
    const away = new Error("The receiver is away.");
    const [chat, issues] = [listening(away), listening()];

    await expect(toEvery([chat, issues]).announce(TEST_PROJECT, notice)).rejects.toBe(away);
    expect(issues.told).toEqual([notice]);

    const [first, second] = [listening(), listening(away)];
    await expect(toEvery([first, second]).announce(TEST_PROJECT, notice)).rejects.toBe(away);
    expect(first.told).toEqual([notice]);
  });
});

describe("the issues of GitHub, put together", () => {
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
      const { inbox } = withGitHub(listening(), { tell: (about, wrong) => told.push([about, wrong]) }, {});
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
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Finding, ProjectConfig } from "@boros/application";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubCheckup } from "../checkup.ts";
import { credentialProgram, silentProgram } from "../testing/credentials.ts";
import { BLOG, REPOSITORY, type Stage, shopWith, stages } from "../testing/shop.ts";

const stage = stages();
afterEach(async () => {
  vi.unstubAllGlobals();
  await stage.close();
});

/** What a look at one project finds, with the GitHub of a stage. It never says the secret. */
async function lookAt({ github }: Stage, project: ProjectConfig): Promise<Finding> {
  const found = await new GitHubCheckup({ api: github.url, timeoutMs: 300 }).examine({ projects: [project] });
  expect(found).toHaveLength(1);
  expect(JSON.stringify(found)).not.toContain(github.token);
  return found[0] ?? { name: "nothing", status: "absent", seen: "nothing" };
}

const wrong = (seen: string, advice: string) => ({
  name: "GitHub",
  project: "shop",
  status: "wrong",
  seen,
  advice,
});

const CHECK_THE_TOKEN =
  "Check the name of the repository in the project file, and that the token which the program of `remote.credentials` hands over still works and may read that repository.";

describe("a look at GitHub that is refused", () => {
  it("is wrong when GitHub does not take the secret, and reads no further", async () => {
    const opened = await stage.open();
    const { program } = credentialProgram(`${opened.folder}/other`, "another-secret");
    expect(await lookAt(opened, shopWith(program))).toEqual(
      wrong(
        `GitHub answered 401 when asked for the repository ${REPOSITORY} with the secret of the project.`,
        CHECK_THE_TOKEN,
      ),
    );
    expect(opened.github.asked()).toEqual([`GET /repos/${REPOSITORY}`]);
  });

  it("is wrong when the secret may not read what the project asks, and names it", async () => {
    const opened = await stage.open();
    opened.github.answer = (call) =>
      call.path.includes("/issues")
        ? { status: 403, body: { message: "Resource not accessible" } }
        : undefined;
    expect(await lookAt(opened, opened.project)).toEqual(
      wrong(
        `GitHub answered 403 when asked to read the issues of ${REPOSITORY}.`,
        "Give the token the right to read the issues of that repository.",
      ),
    );
  });

  it("stops at the first thing that is wrong among several", async () => {
    const opened = await stage.open();
    opened.github.answer = (call) => (call.path.includes("/issues") ? { status: 404 } : undefined);
    const project = shopWith(opened.helper.program, { pullRequests: { repository: REPOSITORY } });
    expect((await lookAt(opened, project)).seen).toBe(
      `GitHub answered 404 when asked to read the issues of ${REPOSITORY}.`,
    );
    expect(opened.github.asked()).toHaveLength(2);
  });

  it("is wrong when GitHub gives no answer, and says only that", async () => {
    const opened = await stage.open();
    opened.github.answer = () => "silence";
    expect(await lookAt(opened, opened.project)).toEqual(
      wrong(
        "GitHub gave no answer when it was read with the secret of the project.",
        "Check that this machine reaches GitHub, and run the check again.",
      ),
    );
  });

  it.each([
    {
      of: "the repository",
      refused: `/repos/${REPOSITORY}`,
      calls: 1,
      asked: `for the repository ${REPOSITORY} with the secret of the project`,
    },
    {
      of: "its issues",
      refused: `/repos/${REPOSITORY}/issues?per_page=1`,
      calls: 2,
      asked: `to read the issues of ${REPOSITORY}`,
    },
  ])(
    "is wrong when the answer about $of is not JSON, says what it is and what to look at",
    async ({ refused, calls, asked }) => {
      const opened = await stage.open();
      opened.github.answer = (call) =>
        call.path === refused ? { status: 200, body: "<html>Sign in to this network</html>" } : undefined;
      expect(await lookAt(opened, opened.project)).toEqual(
        wrong(
          `GitHub answered with something that is not JSON when asked ${asked}.`,
          "Check that no proxy and no sign-in page of the network answers this machine in the place of GitHub, and run the check again.",
        ),
      );
      expect(opened.github.calls).toHaveLength(calls);
    },
  );

  it("is wrong by its status, and not by its body, when GitHub refuses with something that is not JSON", async () => {
    const opened = await stage.open();
    opened.github.answer = () => ({ status: 502, body: "<html>Bad gateway</html>" });
    expect((await lookAt(opened, opened.project)).seen).toBe(
      `GitHub answered 502 when asked for the repository ${REPOSITORY} with the secret of the project.`,
    );
  });

  it.each([`/repos/${REPOSITORY}`, `/repos/${REPOSITORY}/issues?per_page=1`])(
    "gave no answer when what GitHub sends for %s breaks off in the middle",
    async (broken) => {
      const opened = await stage.open();
      opened.github.answer = (call) =>
        call.path === broken ? { status: 200, body: '{ "full_name": ', breaksOff: true } : undefined;
      expect((await lookAt(opened, opened.project)).seen).toBe(
        "GitHub gave no answer when it was read with the secret of the project.",
      );
    },
  );

  it("is wrong when the credential program hands over no secret, and repeats nothing it printed", async () => {
    const opened = await stage.open();
    const advice =
      "Run the program of `remote.credentials` by hand with the word `get` after its own, and give it the lines `protocol=https` and `host=github.com` and an empty line: it has to print a line that starts with `password=`.";

    const seen = "The credential program of the project handed over no secret for github.com.";

    const silent = credentialProgram(`${opened.folder}/silent`, "", "echo 'fatal: the-vault-is-locked'");
    expect(await lookAt(opened, shopWith(silent.program))).toEqual({
      ...wrong(seen, advice),
      said: "The credential program of the project answered with no secret for github.com.",
    });

    expect(await lookAt(opened, shopWith([`${opened.folder}/no-such-program`]))).toEqual({
      ...wrong(seen, advice),
      said: "The credential program of the project did not hand over the secret of github.com: it failed, or took too long.",
    });
    expect(opened.github.calls).toEqual([]);
  });
});

describe("a look at GitHub, with a credential program that says nothing", () => {
  it("waits for it as long as it was told and no longer, and calls that a failure", async () => {
    const opened = await stage.open();
    // No clock is read here: the program never answers, so only the limit can end the look, and a
    // look that waited for the program would go on until the time limit of this test.
    const silent = silentProgram(`${opened.folder}/silent`);
    const part = new GitHubCheckup({ api: opened.github.url, credentialTimeoutMs: 200 });

    const found = await part.examine({ projects: [shopWith(silent.program)] });

    expect(found[0]?.said).toBe(
      "The credential program of the project did not hand over the secret of github.com: it failed, or took too long.",
    );
    expect(opened.github.calls).toEqual([]);
  });
});

describe("a look at GitHub, as it is wired", () => {
  it("reads GitHub itself when no other address is given, follows no redirection, and looks at every project", async () => {
    const opened = await stage.open();
    const asked: { address: string; redirect: unknown; method: unknown; timed: boolean }[] = [];
    vi.stubGlobal("fetch", async (address: unknown, init: RequestInit = {}) => {
      asked.push({
        address: String(address),
        redirect: init.redirect,
        method: init.method,
        timed: init.signal instanceof AbortSignal,
      });
      return new Response("{}", { status: 200 });
    });

    const found = await new GitHubCheckup().examine({ projects: [BLOG, opened.project] });

    expect(found.map((finding) => `${finding.project} ${finding.status}`)).toEqual([
      "blog absent",
      "shop ok",
    ]);
    expect(asked).toEqual([
      {
        address: `https://api.github.com/repos/${REPOSITORY}`,
        redirect: "error",
        method: undefined,
        timed: true,
      },
      {
        address: `https://api.github.com/repos/${REPOSITORY}/issues?per_page=1`,
        redirect: "error",
        method: undefined,
        timed: true,
      },
    ]);
  });
});

describe("a look at GitHub that fails for another reason than an answer that never came", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** A project whose credential program hands over a secret, with no server to play GitHub. */
  function projectAlone(): ProjectConfig {
    const folder = mkdtempSync(join(tmpdir(), "boros-checkup-"));
    folders.push(folder);
    return shopWith(credentialProgram(folder, "a-secret").program);
  }

  it("fails with what failed, and says nowhere that GitHub gave no answer", async () => {
    const project = projectAlone();
    // An answer that a reading cannot use: it has no headers.
    vi.stubGlobal("fetch", async () => ({ status: 200, json: async () => ({}) }));

    const failure: unknown = await new GitHubCheckup({ timeoutMs: 300 })
      .examine({ projects: [project] })
      .then(
        (found) => found,
        (thrown: unknown) => thrown,
      );

    expect(failure).toBeInstanceOf(TypeError);
    expect(String(failure)).not.toContain("gave no answer");
  });

  it("is wrong when GitHub answers for the repository and then gives no answer, and says only that", async () => {
    const project = projectAlone();
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      if (calls > 1) throw new TypeError("fetch failed");
      return new Response("{}", { status: 200 });
    });

    expect(await new GitHubCheckup({ timeoutMs: 300 }).examine({ projects: [project] })).toEqual([
      wrong(
        "GitHub gave no answer when it was read with the secret of the project.",
        "Check that this machine reaches GitHub, and run the check again.",
      ),
    ]);
    expect(calls).toBe(2);
  });
});
